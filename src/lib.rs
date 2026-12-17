// [INPUT]: 构建生成的 odyssey.v1
// [OUTPUT]: 公共协议和反射描述
// [POS]: 适配器、服务和测试共用此库
// [PROTOCOL]: Update this header on change, then check AGENTS.md

pub mod api {
    tonic::include_proto!("odyssey.v1");
}
pub const DESCRIPTOR: &[u8] = tonic::include_file_descriptor_set!("odyssey");
