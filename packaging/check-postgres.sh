#!/bin/sh
# [INPUT]: 本地 PostgreSQL 工具和可选 Cargo 构建参数
# [OUTPUT]: 独立数据库上的部署配置、端口与证书重启切换、系统限额、定时维护与磁盘预留热更新、分类传输并发与排队、Protocol 元数据、权限、回执与事件续读、站点工号与邮箱匹配、映射冲突和撤销、旧账号邮箱回填、两种密码登录入口共享限频、本人偏好及跨引擎设置恢复、CLI 激活与账号邮箱管理、跨引擎恢复后的用户名与邮箱登录、按仓并行、备份时写入、指标导出、合并队列、CI 令牌轮换、在线备份、单仓恢复、跨仓刷新、变基、评论数量及字节分页、评审分页、旧评审升级、撤回后合并门槛和幂等回执、仓库导入授权、TLS 导入进程、镜像预演、批量导出、密钥轮换、Webhook 重投及服务端签名投递与跨引擎恢复、托管、跨仓检索与保存查询、符号索引与权限、项目和超大卡片、知识协作、历史导入和在线维护回归、双向恢复和凭证失效验证
# [POS]: CI 和本地共用，只允许当前用户经临时 Unix 套接字连接
# [PROTOCOL]: Update this header on change, then check AGENTS.md

set -eu
PATH="$(pg_config --bindir):$PATH"
work=$(mktemp -d /tmp/og-pg.XXXXXXXX)
cleanup() {
    pg_ctl -D "$work/data" -m fast -w stop >/dev/null || return 1
    rm -rf "$work"
}
unset PGDATABASE PGUSER PGPORT PGSERVICE PGPASSWORD OPENGIT_DATABASE_URL_FILE OPENGIT_DATABASE_CA
export PGHOST="$work"
initdb -D "$work/data" --encoding=UTF8 --locale=C --auth-local=trust --auth-host=reject > "$work/init.log"
pg_ctl -D "$work/data" -o "-k $work -c listen_addresses=''" -l "$work/log" -w start
trap cleanup EXIT
number=0
for case_name in protocol_matrix::request_metadata_and_error_contract_are_stable protocol_matrix::health_and_capabilities_are_consistent \
    protocol_matrix::idempotency_replay_and_conflict_are_distinguishable protocol_matrix::receipt_and_replay_recheck_role_and_token \
    protocol_matrix::event_epoch_cursor_and_int64_boundary_are_bound protocol_matrix::subscribe_keeps_metadata_on_revocation_and_expiry \
    protocol_matrix::discussion_receipts_follow_authorship_and_current_role \
    user_preferences::profile_reads_need_no_writes user_preferences::own_preferences_and_restricted_tokens \
    user_preferences::preferences_survive_restart_and_restore user_preferences::repository_restore_preserves_current_account_preferences \
    from_sqlite:user_preferences::preferences_survive_restart_and_restore to_sqlite:user_preferences::preferences_survive_restart_and_restore \
    site_users::site_backup_rotation_and_rename to_sqlite:site_users::site_backup_rotation_and_rename from_sqlite:site_users::site_backup_rotation_and_rename \
    site_users::site_cross_repo_git_membership_and_create site_users::site_provision_and_revoke site_users::site_confirmation_is_unique_and_independent_of_native_access \
    site_employee::employee_id_matches_login_and_rejects_claims_on_another_binding \
    site_employee::email_and_employee_disagreement_requires_explicit_confirmation \
    site_employee::employee_id_never_claims_a_disabled_user_or_organization \
    account_email::upgrade_v28_preserves_credentials_and_assigns_stable_placeholders \
    account_email::both_password_entrypoints_share_one_account_budget \
    account_email::unique_email_and_credentials account_email::git_author_is_resolved_from_current_email \
    og::cli_workflow passwords::initial_admin_and_public_registration \
    passwords::password_changes_revoke_other_tokens_and_survive_restart passwords::registration_race_has_one_winner \
    passwords::password_login_and_registration_are_rate_limited passwords::password_accounts_survive_backup_and_restore \
    from_sqlite:passwords::password_accounts_survive_backup_and_restore to_sqlite:passwords::password_accounts_survive_backup_and_restore \
    backup::online_snapshot from_sqlite:backup::online_snapshot to_sqlite:backup::online_snapshot \
    backup::writes_during_copy metrics::export_monitoring \
    concurrency::repository_writers concurrency::postgres_write_barriers \
    queue::queue_pagination_and_scopes queue::queue_backoff_retry_and_revocation \
    backup::backup_guardrails restore_repo::repository_point_in_time restore_repo::approvals_and_board restore_repo::interrupted_switch \
    restore_repo::review_ids_survive_multiple_restores restore_repo::replay_after_restore \
    queue::pending_page_does_not_starve_other_repos queue::impossible_ff_does_not_block_other_repos \
    policy::service_token_rotation_rebinds_required_checks \
    contribution::refresh_and_rebase reviews::versioned_review_history reviews::paged_discussions \
    reviews::actions::withdrawal_blocks_merge_until_new_approval reviews::actions::typed_operation_receipts \
    reviews::actions::upgrade_v28_preserves_approval_and_review_history \
    history::collaboration_restore from_sqlite:history::collaboration_restore to_sqlite:history::collaboration_restore \
    history::conflict_is_atomic_and_admin_only history::cli_github_and_resume \
    forum::forum_permissions_and_answers forum::og_discussion \
    wiki::revisions_and_access wiki::snapshot_paging_and_export \
       projects::oversized_card_remains_editable projects::first_custom_column_has_a_fresh_id \
    projects::board_visibility_and_restore from_sqlite:projects::board_visibility_and_restore to_sqlite:projects::board_visibility_and_restore \
    search_symbols::upgrade_v25_keeps_documents_and_falls_back_until_rebuild \
    search_symbols::index_cli_and_incremental_revision search_symbols::scopes_paths_and_revocation \
    discovery::saved_resource_search_round_trip_and_legacy_compatibility \
    discovery::saved_search_permissions_and_versions discovery::search_cursor::visibility_and_cache \
    mirrors::mirror_preview_and_batch_export hooks::filtered_delivery_and_replay \
    deployment_network::network_admin_restart_and_rescue webhooks::origin_policy_applies_to_existing_hooks_and_retries \
    webhooks::webhook_management_requires_personal_admin_and_current_version \
    webhooks::signed_push_retries_after_restart_and_respects_subscription_changes \
    webhooks::restore_disables_webhooks_until_rekeyed \
    from_sqlite:webhooks::restore_disables_webhooks_until_rekeyed to_sqlite:webhooks::restore_disables_webhooks_until_rekeyed \
    client::native_clone_and_key_revocation client::token_admin_and_changes \
    client::mirror_export_and_import client::saved_search_round_trip client::project_first_column_and_mr \
    team_release_restore from_sqlite:team_release_restore to_sqlite:team_release_restore actual_git \
    failures::stream_and_snapshot failures::privileges_and_lifecycle \
    failures::stale_approvals_conflict_and_replay hosting::reject_lost_refs_and_mismatched_release \
    hosting::data_directory_is_portable_and_bound_to_engine hosting::fork_snapshot_batch_and_ref_recovery \
    hosting::empty_default_and_mr_history embedded::embedded_lifecycle native::native_git_interoperability \
    policy::deploy_key_is_scoped_and_revoked policy::merge_uses_checked_preview_and_base_owners \
    policy::org_defaults_and_nested_grants policy::signed_rules_check_history_and_tags \
    maintenance_settings::maintenance_settings_reschedule_without_restart maintenance_settings::maintenance_settings_retention_applies_only_to_new_deletions \
    system_settings::system_settings_space_and_legacy_updates \
    system_settings::system_settings_access_versions_and_restart system_settings::system_settings_live_subscriptions_and_request_rate \
    failures::subscriptions_have_independent_capacity upkeep::subscription_polls_do_not_consume_request_quota \
    upkeep::scheduled_gc_and_verify upkeep::online_maintenance upkeep::active_streams \
    import_grants::atomic_import_and_lfs import_grants::import_revocation_and_review_page \
    import_transport::tls_worker_git_and_lfs lfs::lfs_integrity_and_grants
do
    number=$((number+1))
    db="og$number"
    createdb "$db"
    createdb "${db}restore"
    export OPENGIT_DATABASE=postgres
    export OPENGIT_DATABASE_URL="host=$work dbname=$db sslmode=disable"
    export OPENGIT_TEST_RESTORE_URL="host=$work dbname=${db}restore sslmode=disable"
    case "$case_name" in
        from_sqlite:*) export OPENGIT_DATABASE=sqlite; unset OPENGIT_DATABASE_URL; case_name="${case_name#*:}" ;;
        to_sqlite:*) export OPENGIT_TEST_RESTORE_URL=""; case_name="${case_name#*:}" ;;
    esac
    cargo test --locked "$@" --test journeys "$case_name" -- --exact > "$work/test.log" 2>&1 || {
        cat "$work/test.log"; tail -15 "$work/log"; exit 1
    }
    grep -F '1 passed' "$work/test.log" || { cat "$work/test.log"; exit 1; }
    echo "$case_name passed ($number)"
done
