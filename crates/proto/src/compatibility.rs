// [INPUT]: 1.17 源码基线描述符与本次构建生成的 opengit.v1 描述符
// [OUTPUT]: 检查已发布的字段号与类型、枚举、RPC、流方向和公开导入能否继续使用，回归旧工作项和评论 JSON 的读取
// [POS]: 仅用于协议兼容回归，忽略源码位置、注释与声明顺序
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Context, Result, ensure};
use prost::Message;
use prost_types::{
    DescriptorProto, EnumDescriptorProto, FieldDescriptorProto, FileDescriptorProto,
    FileDescriptorSet,
};

const BASELINE: &[u8] = include_bytes!("../opengit-1.17.protoset");

fn check_enums(old: &[EnumDescriptorProto], new: &[EnumDescriptorProto]) -> Result<()> {
    for enumeration in old {
        let name = enumeration.name();
        let current = new
            .iter()
            .find(|e| e.name() == name)
            .with_context(|| format!("removed enum {name}"))?;
        for value in &enumeration.value {
            ensure!(
                current
                    .value
                    .iter()
                    .any(|v| v.name() == value.name() && v.number() == value.number()),
                "removed or renumbered {name}.{} = {}",
                value.name(),
                value.number()
            );
        }
    }
    Ok(())
}

// protoc 为 optional 字段生成合成 oneof。重排声明会改变索引，比较所属组的名称即可。
fn oneof<'a>(message: &'a DescriptorProto, field: &FieldDescriptorProto) -> Option<&'a str> {
    field
        .oneof_index
        .map(|i| message.oneof_decl[i as usize].name())
}

fn check_messages(old: &[DescriptorProto], new: &[DescriptorProto]) -> Result<()> {
    for message in old {
        let name = message.name();
        let current = new
            .iter()
            .find(|m| m.name() == name)
            .with_context(|| format!("removed message {name}"))?;
        ensure!(
            message.options.as_ref().is_some_and(|o| o.map_entry())
                == current.options.as_ref().is_some_and(|o| o.map_entry()),
            "changed map representation of {name}"
        );
        for field in &message.field {
            let tag = field.number();
            let candidate = current
                .field
                .iter()
                .find(|f| f.number() == tag)
                .with_context(|| format!("removed {name}.{} = {tag}", field.name()))?;
            ensure!(
                candidate.name() == field.name()
                    && candidate.json_name() == field.json_name()
                    && candidate.r#type() == field.r#type()
                    && candidate.type_name() == field.type_name()
                    && candidate.label() == field.label()
                    && candidate.proto3_optional() == field.proto3_optional()
                    && oneof(message, field) == oneof(current, candidate),
                "changed {name}.{} = {tag} to {candidate:?}",
                field.name()
            );
        }
        let last = message
            .field
            .iter()
            .map(FieldDescriptorProto::number)
            .max()
            .unwrap_or(0);
        for field in &current.field {
            ensure!(
                field.number() > last
                    || message
                        .field
                        .iter()
                        .any(|old| old.number() == field.number()),
                "new field {name}.{} must use a tag above {last}",
                field.name()
            );
        }
        check_messages(&message.nested_type, &current.nested_type).context(name.to_owned())?;
        check_enums(&message.enum_type, &current.enum_type).context(name.to_owned())?;
    }
    Ok(())
}

fn public_imports(file: &FileDescriptorProto) -> impl Iterator<Item = &str> {
    file.public_dependency
        .iter()
        .map(|&i| file.dependency[i as usize].as_str())
}

fn check_schema(old: &FileDescriptorSet, new: &FileDescriptorSet) -> Result<()> {
    for file in &old.file {
        let name = file.name();
        let current = new
            .file
            .iter()
            .find(|f| f.name() == name)
            .with_context(|| format!("removed {name}"))?;
        ensure!(
            file.package() == current.package() && file.syntax() == current.syntax(),
            "changed package or syntax in {name}"
        );
        for dependency in public_imports(file) {
            ensure!(
                public_imports(current).any(|d| d == dependency),
                "{name} no longer publicly imports {dependency}"
            );
        }
        for service in &file.service {
            let implementation = current
                .service
                .iter()
                .find(|s| s.name() == service.name())
                .with_context(|| format!("removed service {}", service.name()))?;
            for rpc in &service.method {
                let method = implementation
                    .method
                    .iter()
                    .find(|m| m.name() == rpc.name())
                    .with_context(|| format!("removed RPC {}", rpc.name()))?;
                ensure!(
                    method.input_type() == rpc.input_type()
                        && method.output_type() == rpc.output_type()
                        && method.client_streaming() == rpc.client_streaming()
                        && method.server_streaming() == rpc.server_streaming(),
                    "changed signature of {}",
                    rpc.name()
                );
            }
        }
        check_messages(&file.message_type, &current.message_type).context(name.to_owned())?;
        check_enums(&file.enum_type, &current.enum_type).context(name.to_owned())?;
    }
    Ok(())
}

#[test]
fn current_descriptor_preserves_1_17() -> Result<()> {
    let baseline = FileDescriptorSet::decode(BASELINE)?;
    let current = FileDescriptorSet::decode(crate::DESCRIPTOR)?;
    let rpc_count: usize = baseline
        .file
        .iter()
        .flat_map(|f| &f.service)
        .map(|s| s.method.len())
        .sum();
    assert_eq!(rpc_count, 235);
    check_schema(&baseline, &current)
}

#[test]
fn rejects_reused_tags_and_changed_types() -> Result<()> {
    use prost_types::field_descriptor_proto::Type;

    let baseline = FileDescriptorSet::decode(BASELINE)?;
    // int64 与 uint64 使用相同的 wire type，仍不能改变客户端看到的范围。
    for (name, kind) in [("before", Type::Int64), ("after", Type::Uint64)] {
        let mut changed = baseline.clone();
        let after = changed
            .file
            .iter_mut()
            .flat_map(|f| &mut f.message_type)
            .find(|m| m.name() == "EventQuery")
            .unwrap()
            .field
            .iter_mut()
            .find(|f| f.name() == "after")
            .unwrap();
        after.name = Some(name.into());
        after.r#type = Some(kind as i32);
        let error = check_schema(&baseline, &changed).unwrap_err();
        assert!(format!("{error:#}").contains("EventQuery.after"));
    }
    Ok(())
}

#[test]
fn rejects_changed_stream_directions() -> Result<()> {
    let baseline = FileDescriptorSet::decode(BASELINE)?;
    let mut changed = baseline.clone();
    let git = changed
        .file
        .iter_mut()
        .flat_map(|f| &mut f.service)
        .flat_map(|s| &mut s.method)
        .find(|m| m.name() == "Git")
        .unwrap();
    git.client_streaming = Some(false);
    let error = check_schema(&baseline, &changed).unwrap_err();
    assert!(error.to_string().contains("Git"));
    Ok(())
}

#[test]
fn format_28_items_and_comments_without_attachment_fields() {
    fn legacy(record: impl serde::Serialize) -> serde_json::Value {
        let mut value = serde_json::to_value(record).unwrap();
        for field in ["attachment_ids", "attachments"] {
            assert!(value.as_object_mut().unwrap().remove(field).is_some());
        }
        value
    }

    let item = crate::api::Item {
        number: 1,
        title: "old issue".into(),
        ..Default::default()
    };
    let comment = crate::api::Discussion {
        number: 1,
        body: "old comment".into(),
        ..Default::default()
    };
    assert_eq!(
        serde_json::from_value::<crate::api::Item>(legacy(&item)).unwrap(),
        item
    );
    assert_eq!(
        serde_json::from_value::<crate::api::Discussion>(legacy(&comment)).unwrap(),
        comment
    );
    let mut damaged = legacy(item);
    damaged.as_object_mut().unwrap().remove("title");
    assert!(serde_json::from_value::<crate::api::Item>(damaged).is_err());
}
