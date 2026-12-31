// [INPUT]: ../../proto 下的协议模块与 protoc
// [OUTPUT]: Rust 客户端、服务端和协议描述，兼容早期事件查询、仓库摘要、单人指派、无附件字段的工作项和评论、无撤回标记的评审
// [POS]: 构建时生成协议，保持单一来源
// [PROTOCOL]: Update this header on change, then check AGENTS.md

fn main() {
    println!("cargo:rerun-if-changed=../../proto");
    tonic_prost_build::configure()
        .file_descriptor_set_path(
            std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("opengit.bin"),
        )
        .type_attribute(".", "#[derive(serde::Serialize, serde::Deserialize)]")
        .type_attribute(
            ".opengit.v1.HistoryRecord",
            "#[serde(default, deny_unknown_fields)]",
        )
        .field_attribute(".opengit.v1.Decision.withdrawn", "#[serde(default)]")
        .field_attribute(".opengit.v1.Item.assignees", "#[serde(default)]")
        .field_attribute(".opengit.v1.Item.attachment_ids", "#[serde(default)]")
        .field_attribute(".opengit.v1.Item.attachments", "#[serde(default)]")
        .field_attribute(".opengit.v1.Discussion.attachment_ids", "#[serde(default)]")
        .field_attribute(".opengit.v1.Discussion.attachments", "#[serde(default)]")
        .field_attribute(".opengit.v1.EventQuery.latest", "#[serde(default)]")
        .field_attribute(".opengit.v1.Repository.stars", "#[serde(default)]")
        .field_attribute(".opengit.v1.Repository.updated", "#[serde(default)]")
        .field_attribute(".opengit.v1.Repository.language", "#[serde(default)]")
        .field_attribute(".opengit.v1.Repository.lfs_objects", "#[serde(default)]")
        .field_attribute(".opengit.v1.Repository.lfs_bytes", "#[serde(default)]")
        .field_attribute(
            ".opengit.v1.Repository.upstream_id",
            r#"#[serde(default, skip_serializing_if = "String::is_empty")]"#,
        )
        .compile_protos(&["../../proto/opengit.proto"], &["../../proto"])
        .expect("生成 gRPC 契约");
}
