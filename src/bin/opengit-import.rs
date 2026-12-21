// [INPUT]: 私有 Unix 套接字、临时目录及 OpenGit TLS 配置
// [OUTPUT]: 有界导入执行进程，不监听网络端口
// [POS]: Web 的独立 Git 客户端，不挂载服务数据或个人凭证库
// [PROTOCOL]: Update this header on change, then check AGENTS.md
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    opengit_cli::import_worker::run().await
}
