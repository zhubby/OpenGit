// [INPUT]: opengit-remote 适配器
// [OUTPUT]: Git 可调用的独立进程
// [POS]: opengit:// 的客户端入口，共用 gRPC 双向流
// [PROTOCOL]: Update this header on change, then check AGENTS.md

fn main() -> anyhow::Result<()> {
    opengit_remote::run()
}
