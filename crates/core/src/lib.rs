// [INPUT]: SQLite、裸仓库与 Protobuf
// [OUTPUT]: 应用、维护入口、启动配置和 Git 会话
// [POS]: 各协议共享同一实例和写入锁
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod activity;
mod code;
mod git;
mod identity;
mod issues;
mod keys;
mod maintenance;
mod merge;
mod releases;
mod repos;
mod rpc;
mod store;
mod transport;

pub use maintenance::offline;
pub use store::App;

pub use transport::{Access, Protocol, pack, repository_path};

// 逐项读取服务配置，避免升级时改用空数据目录。
pub fn config(key: &str) -> Option<std::ffi::OsString> {
    std::env::var_os(format!("OPENGIT_{key}"))
        .or_else(|| std::env::var_os(format!("ODYSSEY_{key}")))
}
