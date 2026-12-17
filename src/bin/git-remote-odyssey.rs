// [INPUT]: opengit-remote 适配器
// [OUTPUT]: Git 可调用的独立进程
// [POS]: 兼容旧版 odyssey:// 远端，共用 OpenGit 客户端
// [PROTOCOL]: Update this header on change, then check AGENTS.md

fn main() -> anyhow::Result<()> {
    opengit_remote::run()
}
