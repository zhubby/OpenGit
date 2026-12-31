// [INPUT]: 构建生成的 opengit.v1 和测试用的 1.17 描述符
// [OUTPUT]: 公共协议、反射描述和基础指标格式
// [POS]: 适配器、服务和测试共用此库
// [PROTOCOL]: Update this header on change, then check AGENTS.md

#[cfg(test)]
mod compatibility;
pub mod metrics;

pub mod api {
    tonic::include_proto!("opengit.v1");
}
pub const DESCRIPTOR: &[u8] = tonic::include_file_descriptor_set!("opengit");
