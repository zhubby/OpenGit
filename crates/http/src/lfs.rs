// [INPUT]: Git LFS Batch JSON、Basic 凭证和二进制对象流
// [OUTPUT]: 同源传输地址、上传状态和带长度的对象下载
// [POS]: Git HTTP 监听器的协议适配层，授权和数据一致性由核心保证
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{challenge, credentials};
use axum::{
    body::{Body, Bytes, to_bytes},
    extract::Request,
    http::{Method, StatusCode, header, uri::Authority},
    response::{IntoResponse, Response},
};
use opengit_core::{
    Access, App,
    lfs::{self, Action, Object, Operation},
    repository_path,
};
use serde_json::json;
use std::time::Duration;
use tokio_stream::StreamExt;
use tokio_util::io::StreamReader;
use tonic::{Code, Status};

#[derive(Clone, Copy)]
pub(super) struct Scheme(pub &'static str);

#[derive(serde::Deserialize)]
struct Batch {
    operation: Operation,
    objects: Vec<Object>,
    #[serde(default)]
    transfers: Vec<String>,
    hash_algo: Option<String>,
}

pub(super) async fn handle(app: &App, req: Request) -> Response {
    let Some((prefix, object)) = req.uri().path().split_once("/info/lfs/objects/") else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(repo) = repository_path(prefix) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let (repo, access) = if let Some(access) = credentials(&req) {
        (repo, access)
    } else {
        let ticket = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|s| s.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "));
        if let Some(ticket) = ticket {
            let size = match *req.method() {
                Method::GET => None,
                Method::PUT => match content_length(&req) {
                    Some(n) => Some(n),
                    None => return StatusCode::LENGTH_REQUIRED.into_response(),
                },
                _ => return challenge(),
            };
            match lfs::redeem(app, ticket, &repo, object, size).await {
                Ok(auth) => auth,
                Err(_) => return challenge(),
            }
        } else {
            // The core authorization layer permits this access only for a
            // public repository download and rejects anonymous uploads.
            (repo, Access::anonymous())
        }
    };
    let result = match *req.method() {
        Method::POST if object == "batch" && req.uri().query().is_none() => {
            batch(app, access, repo, req).await
        }
        Method::GET if req.uri().query().is_none() => {
            get(app, access, repo, object.to_owned()).await
        }
        Method::PUT => put(app, access, repo, object.to_owned(), req).await,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    match result {
        Ok(reply) => reply,
        Err(error) => match error.code() {
            Code::Unauthenticated => challenge(),
            Code::PermissionDenied => StatusCode::FORBIDDEN.into_response(),
            Code::NotFound => StatusCode::NOT_FOUND.into_response(),
            Code::InvalidArgument => StatusCode::UNPROCESSABLE_ENTITY.into_response(),
            Code::FailedPrecondition => StatusCode::CONFLICT.into_response(),
            Code::DeadlineExceeded => StatusCode::REQUEST_TIMEOUT.into_response(),
            Code::ResourceExhausted => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
            Code::Unavailable => StatusCode::SERVICE_UNAVAILABLE.into_response(),
            _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        },
    }
}

fn origin(req: &Request) -> Option<String> {
    let scheme = req.extensions().get::<Scheme>()?.0;
    let authority = if let Some(value) = req.uri().authority() {
        value.clone()
    } else {
        req.headers()
            .get(header::HOST)?
            .to_str()
            .ok()?
            .parse::<Authority>()
            .ok()?
    };
    if authority.host().is_empty() || authority.as_str().contains('@') {
        return None;
    }
    Some(format!("{scheme}://{authority}"))
}

async fn batch(app: &App, access: Access, repo: String, req: Request) -> Result<Response, Status> {
    let Some(host) = origin(&req) else {
        return Ok(StatusCode::BAD_REQUEST.into_response());
    };
    let base = format!("{host}/{repo}.git/info/lfs/objects");
    let bytes = tokio::time::timeout(
        Duration::from_secs(15),
        to_bytes(req.into_body(), 1024 * 1024),
    )
    .await
    .map_err(|_| Status::deadline_exceeded("batch timeout"))?
    .map_err(|_| Status::resource_exhausted("batch too large"))?;
    let batch: Batch = serde_json::from_slice(&bytes)
        .map_err(|_| Status::invalid_argument("invalid LFS batch"))?;
    if !batch.transfers.is_empty() && !batch.transfers.iter().any(|s| s == "basic")
        || batch.hash_algo.is_some_and(|s| s != "sha256")
    {
        return Err(Status::invalid_argument("unsupported LFS transfer"));
    }
    let items = lfs::batch(app, access, repo, batch.operation, batch.objects).await?;
    let mut objects = Vec::with_capacity(items.len());
    for (Object { oid, size }, action) in items {
        let mut item = json!({"oid":oid,"size":size});
        match action {
            Action::Missing => item["error"] = json!({"code":404,"message":"object not found"}),
            Action::Invalid => item["error"] = json!({"code":422,"message":"invalid oid or size"}),
            Action::Present => (),
            Action::Transfer(ticket) => {
                item["authenticated"] = json!(true);
                let name = match batch.operation {
                    Operation::Upload => "upload",
                    Operation::Download => "download",
                };
                item["actions"][name] = json!({
                    "href":format!("{base}/{oid}"),
                    "header":{"Authorization":format!("Bearer {ticket}")},
                    "expires_in":lfs::TICKET_LIFETIME,
                });
            }
        }
        objects.push(item);
    }
    Ok((
        [
            (header::CONTENT_TYPE, "application/vnd.git-lfs+json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        json!({"transfer":"basic","hash_algo":"sha256","objects":objects}).to_string(),
    )
        .into_response())
}

fn content_length(req: &Request) -> Option<i64> {
    req.headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.parse().ok())
}

async fn put(
    app: &App,
    access: Access,
    repo: String,
    oid: String,
    req: Request,
) -> Result<Response, Status> {
    let Some(size) = content_length(&req) else {
        return Ok(StatusCode::LENGTH_REQUIRED.into_response());
    };
    if req.uri().query().is_some() {
        return Ok(StatusCode::BAD_REQUEST.into_response());
    }
    let body = req
        .into_body()
        .into_data_stream()
        .map(|part| part.map_err(std::io::Error::other));
    lfs::upload(
        app,
        access,
        repo,
        Object { oid, size },
        StreamReader::new(body),
    )
    .await?;
    Ok(StatusCode::OK.into_response())
}

async fn get(app: &App, access: Access, repo: String, oid: String) -> Result<Response, Status> {
    let (length, output) = lfs::download(app, access, repo, oid).await?;
    let body =
        Body::from_stream(output.map(|part| part.map(Bytes::from).map_err(std::io::Error::other)));
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
            (header::CONTENT_LENGTH, length.to_string()),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
        body,
    )
        .into_response())
}
