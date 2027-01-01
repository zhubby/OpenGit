// [INPUT]: PostgreSQL 或 SQLite、裸仓库与含用户、仓库、组织和项目管理、仓库摘要、本人偏好、符号检索、知识协作与导入的 Protobuf
// [OUTPUT]: 应用、RPC 元数据与操作回执、服务端 Webhook、随机头像、邮件投递和本人语言偏好、账号邮箱与密码、站点身份映射、评论分页、合并队列、在线备份与进程和业务指标、整库与单仓维护入口、Issue 与评论的本地或 S3 存储、部署状态与 OPENGIT_* 配置和受限导入 Git 会话
// [POS]: 各协议和后台任务共享实例、动态限额和写入锁
// [PROTOCOL]: Update this header on change, then check AGENTS.md

mod account_email;
mod account_security;
mod activity;
#[cfg(test)]
mod admin_directory_tests;
mod admin_repositories;
mod admin_users;
mod background_tasks;
mod backup;
mod business_metrics;
mod code;
mod collaboration;
mod database;
mod deployment;
pub mod deployment_network;
mod discovery;
mod discovery_versions;
mod discussion_pages;
mod export;
mod forum;
mod git;
mod history;
mod home_stats;
mod identity;
mod import_grants;
mod instance_secrets;
mod issue_attachments;
mod issues;
mod iterations;
mod keys;
pub mod lfs;
mod mail;
mod maintenance;
mod merge;
mod migrations;
mod monitor;
mod object_storage;
mod org;
mod owners;
mod passwords;
mod path_rules;
mod personal_profile;
mod platform_task_policy;
mod platform_tasks;
mod policy;
mod projects;
mod protocol;
mod queue;
mod receipts;
mod registration;
mod relations;
mod releases;
mod repos;
mod repository_stats;
mod repository_summary;
mod resource_search;
mod resource_search_knowledge;
mod restore_repo;
mod review_history;
mod rpc;
mod s3;
mod saved;
mod scheduler;
mod search_index;
mod search_index_api;
mod search_symbols;
mod security;
mod signatures;
mod site_users;
mod snapshot;
mod store;
mod stream_limits;
mod system_settings;
mod teams;
mod transport;
mod two_factor;
mod upkeep;
mod user_preferences;
mod webhook_delivery;
mod webhook_target;
mod webhooks;

pub use background_tasks::shutdown_background_tasks;
mod wiki;

pub use maintenance::offline;
pub use store::App;

pub use transport::{Access, Protocol, pack, repository_path};

pub fn config(key: &str) -> Option<std::ffi::OsString> {
    std::env::var_os(format!("OPENGIT_{key}"))
}
