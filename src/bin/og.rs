// [INPUT]: opengit-cli 命令树和运行时
// [OUTPUT]: og 的终端输出与退出码
// [POS]: 仅启动客户端，不打开服务数据目录
// [PROTOCOL]: Update this header on change, then check AGENTS.md

fn main() -> std::process::ExitCode {
    opengit_cli::run()
}
