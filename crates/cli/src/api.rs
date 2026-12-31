// [INPUT]: 编译进客户端的协议描述符与用户提供的 JSON
// [OUTPUT]: 匿名查询 Health，其他一元 RPC 使用当前连接凭证，返回 Protobuf JSON
// [POS]: 仅可调用 OpenGit 已知方法，签发凭证走专用文件输出
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::Client;
use anyhow::{Context, Result, ensure};
use clap::Args;
use prost::Message;
use prost_reflect::{DescriptorPool, DynamicMessage, MessageDescriptor};
use std::{
    fs::File,
    io::{self, Read},
    path::PathBuf,
};
use tonic::{
    Status,
    client::Grpc,
    codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder},
};

#[derive(Args)]
pub(super) struct Call {
    /// 方法名称，如 GetRepository
    method: String,
    /// Protobuf JSON 文件。- 表示标准输入，省略时使用空请求
    #[arg(short = 'i', long)]
    input: Option<PathBuf>,
    /// 仅用于支持幂等键的写操作
    #[arg(long)]
    idempotency_key: Option<String>,
}

impl Call {
    pub(super) fn anonymous(&self) -> bool {
        self.method == "Health"
    }
}

struct DynamicCodec(MessageDescriptor);

impl Codec for DynamicCodec {
    type Encode = DynamicMessage;
    type Decode = DynamicMessage;
    type Encoder = Self;
    type Decoder = Self;
    fn encoder(&mut self) -> Self {
        Self(self.0.clone())
    }
    fn decoder(&mut self) -> Self {
        Self(self.0.clone())
    }
}
impl Encoder for DynamicCodec {
    type Item = DynamicMessage;
    type Error = Status;
    fn encode(&mut self, item: Self::Item, dst: &mut EncodeBuf<'_>) -> Result<(), Self::Error> {
        item.encode(dst)
            .map_err(|e| Status::invalid_argument(e.to_string()))
    }
}
impl Decoder for DynamicCodec {
    type Item = DynamicMessage;
    type Error = Status;
    fn decode(&mut self, src: &mut DecodeBuf<'_>) -> Result<Option<Self::Item>, Self::Error> {
        DynamicMessage::decode(self.0.clone(), src)
            .map(Some)
            .map_err(|e| Status::data_loss(e.to_string()))
    }
}

pub(super) async fn run(cx: &Client, args: Call) -> Result<()> {
    let pool = DescriptorPool::decode(opengit_proto::DESCRIPTOR)?;
    let service = pool
        .get_service_by_name("opengit.v1.OpenGit")
        .context("缺少服务描述符")?;
    let method = service
        .methods()
        .find(|m| m.name() == args.method)
        .context("未知 RPC 方法")?;
    ensure!(
        !method.is_client_streaming() && !method.is_server_streaming(),
        "流式操作请使用专用命令"
    );
    ensure!(
        method.output().name() != "Credential",
        "凭证操作请使用 og auth"
    );
    let anonymous = args.anonymous();
    let reader: Box<dyn Read> = match args.input {
        Some(p) if p.as_os_str() == "-" => Box::new(io::stdin().lock()),
        Some(p) => Box::new(File::open(p)?),
        None => Box::new(io::Cursor::new(b"{}")),
    };
    let mut bytes = Vec::new();
    reader.take(4_194_305).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 4_194_304, "请求超过 4 MiB");
    let mut json = serde_json::Deserializer::from_slice(&bytes);
    let input = DynamicMessage::deserialize(method.input(), &mut json)?;
    json.end()?;
    let mut request = if anonymous {
        tonic::Request::new(input)
    } else {
        cx.request(input)?
    };
    if let Some(key) = args.idempotency_key {
        request
            .metadata_mut()
            .insert("idempotency-key", key.parse()?);
    }
    let mut client = Grpc::new(cx.channel.clone());
    client.ready().await?;
    let path = format!("/{}/{}", service.full_name(), method.name()).parse()?;
    let result = client
        .unary(request, path, DynamicCodec(method.output()))
        .await?
        .into_inner();
    cx.show(&result, serde_json::to_string_pretty(&result)?)
}
