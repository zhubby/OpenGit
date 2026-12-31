// [INPUT]: gRPC 请求元数据、tonic 状态和 OpenGit 构建版本。
// [OUTPUT]: 统一的请求标识、错误码和可重试元数据，供所有 RPC 入口复用。
// [POS]: Protocol 稳定契约的服务端边界，不改变业务状态码或响应消息。
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::store::{Response, Status};
use std::pin::Pin;
use tokio_stream::StreamExt;
use tonic::{Code, Request, metadata::MetadataValue};

pub const REQUEST_ID: &str = "x-request-id";
pub const ERROR_CODE: &str = "x-opengit-error-code";
pub const RETRYABLE: &str = "x-opengit-retryable";
pub const SERVER_VERSION: &str = "x-opengit-server-version";

// 只读取安全的跟踪标识，不向领域方法注入额外请求元数据。
pub fn request_id<T>(request: &Request<T>) -> String {
    request
        .metadata()
        .get(REQUEST_ID)
        .and_then(|value| value.to_str().ok())
        .filter(|value| (1..=96).contains(&value.len()))
        .filter(|value| {
            value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        })
        .map(str::to_owned)
        .unwrap_or_else(crate::store::id)
}

pub fn code_name(code: Code) -> &'static str {
    match code {
        Code::Ok => "OK",
        Code::Cancelled => "CANCELLED",
        Code::Unknown => "UNKNOWN",
        Code::InvalidArgument => "INVALID_ARGUMENT",
        Code::DeadlineExceeded => "DEADLINE_EXCEEDED",
        Code::NotFound => "NOT_FOUND",
        Code::AlreadyExists => "ALREADY_EXISTS",
        Code::PermissionDenied => "PERMISSION_DENIED",
        Code::ResourceExhausted => "RESOURCE_EXHAUSTED",
        Code::FailedPrecondition => "FAILED_PRECONDITION",
        Code::Aborted => "ABORTED",
        Code::OutOfRange => "OUT_OF_RANGE",
        Code::Unimplemented => "UNIMPLEMENTED",
        Code::Internal => "INTERNAL",
        Code::Unavailable => "UNAVAILABLE",
        Code::DataLoss => "DATA_LOSS",
        Code::Unauthenticated => "UNAUTHENTICATED",
    }
}

// 只标记暂时性故障。写入是否已提交仍需调用方核对。
pub fn retryable(code: Code) -> bool {
    matches!(
        code,
        Code::Unavailable | Code::DeadlineExceeded | Code::ResourceExhausted
    )
}

fn insert(map: &mut tonic::metadata::MetadataMap, key: &'static str, value: &str) {
    if let Ok(value) = MetadataValue::try_from(value) {
        map.insert(key, value);
    }
}

pub fn finish<T>(
    result: Result<Response<T>, Status>,
    request_id: &str,
) -> Result<Response<T>, Status> {
    match result {
        Ok(mut response) => {
            insert(response.metadata_mut(), REQUEST_ID, request_id);
            insert(
                response.metadata_mut(),
                SERVER_VERSION,
                env!("CARGO_PKG_VERSION"),
            );
            Ok(response)
        }
        Err(mut status) => {
            annotate_error(&mut status, request_id);
            Err(status)
        }
    }
}

pub type Stream<T> = Pin<Box<dyn tokio_stream::Stream<Item = Result<T, Status>> + Send>>;

// 开流成功后只剩 trailers 能携带状态。沿用开流的请求标识，保持原有背压和取消路径。
pub fn finish_stream<T: Send + 'static>(
    result: Result<Response<crate::transport::Stream<T>>, Status>,
    id: &str,
) -> Result<Response<Stream<T>>, Status> {
    let response = finish(result, id)?;
    let id = id.to_owned();
    Ok(response.map(|stream| {
        Box::pin(stream.map(move |item| {
            item.map_err(|mut status| {
                annotate_error(&mut status, &id);
                status
            })
        })) as Stream<T>
    }))
}

fn annotate_error(status: &mut Status, request_id: &str) {
    let code = status.code();
    insert(status.metadata_mut(), REQUEST_ID, request_id);
    insert(status.metadata_mut(), ERROR_CODE, code_name(code));
    insert(
        status.metadata_mut(),
        RETRYABLE,
        if retryable(code) { "true" } else { "false" },
    );
    insert(
        status.metadata_mut(),
        SERVER_VERSION,
        env!("CARGO_PKG_VERSION"),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_valid_request_id_and_generates_safe_fallback() {
        let mut request = Request::new(());
        request
            .metadata_mut()
            .insert(REQUEST_ID, "trace-1".parse().unwrap());
        assert_eq!(request_id(&request), "trace-1");

        let mut invalid = Request::new(());
        invalid
            .metadata_mut()
            .insert(REQUEST_ID, "bad id".parse().unwrap());
        let id = request_id(&invalid);
        assert!(id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[test]
    fn maps_retryability_without_changing_grpc_code() {
        assert_eq!(code_name(Code::PermissionDenied), "PERMISSION_DENIED");
        assert!(!retryable(Code::Aborted));
        assert!(retryable(Code::Unavailable));
        let result = finish::<()>(Err(Status::resource_exhausted("busy")), "trace");
        let status = result.unwrap_err();
        assert_eq!(status.code(), Code::ResourceExhausted);
        assert_eq!(status.metadata().get(RETRYABLE).unwrap(), "true");
        assert_eq!(status.metadata().get(REQUEST_ID).unwrap(), "trace");
    }
}
