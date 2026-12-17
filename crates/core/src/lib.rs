// [INPUT]: PostgreSQL 或 SQLite、裸仓库与含 Issue 关系的 Protobuf
// [OUTPUT]: 应用、维护入口、OPENGIT_* 配置和 Git 会话
// [POS]: 各协议共享同一实例和写入锁
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod activity;
mod code;
mod collaboration;
mod database;
mod discovery;
mod git;
mod identity;
mod issues;
mod keys;
pub mod lfs;
mod maintenance;
mod merge;
mod migrations;
mod org;
mod owners;
mod policy;
mod relations;
mod releases;
mod repos;
mod rpc;
mod security;
mod signatures;
mod snapshot;
mod store;
mod teams;
mod transport;

pub use maintenance::offline;
pub use store::App;

pub use transport::{Access, Protocol, pack, repository_path};

pub fn config(key: &str) -> Option<std::ffi::OsString> {
    std::env::var_os(format!("OPENGIT_{key}"))
}
