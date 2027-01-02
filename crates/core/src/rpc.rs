// [INPUT]: Protobuf 服务 trait、系统、资源文件存储与部署配置、实例用户、仓库、组织和项目管理、本人令牌身份、站点身份与成员、头像、组织通知、账号邮箱与发信设置、偏好、账号密码、议题指派候选查询与各领域方法
// [OUTPUT]: OpenGit 服务实现及幂等回执响应类型，包含仓库 Webhook、跨仓快照更新、评审历史、评论与评审分页、导入授权、合并队列、密钥与服务令牌轮换、策略查询、跨仓项目、符号检索、个人查询、讨论、Wiki、在线备份、运维监控与历史导入
// [POS]: 按请求区分资料读写，短元数据查询有界排队，单仓和全局调用进入事务执行器，资源文件存储探测、快照、维护与测试邮件分阶段执行，流式调用保留背压并统一标注开流和终态错误
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    protocol::{self, Stream},
    store::*,
};
use opengit_proto::api::open_git_server::OpenGit;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub(crate) enum Scope {
    Repository(String),
    ProfileRead,
}

pub(crate) fn read_only(method: &str) -> bool {
    method.starts_with("list_")
        || method.starts_with("admin_list_")
        || method.starts_with("get_")
        || matches!(
            method,
            "stats"
                | "health"
                | "audit"
                | "read_code"
                | "get_repository_code_stats"
                | "search_code"
                | "search_symbols"
                | "search_resources"
                | "run_saved_search"
                | "run_saved_resources_search"
                | "compare_versions"
                | "generate_release_notes"
                | "get_release_provenance"
                | "timeline"
                | "merge_status"
                | "verify_signature"
                | "admin_get_organization"
        )
}

// 进度、仓库摘要等一次 Web 读取会并行发出多个短查询。避免突发轮询耗尽全部
// 32 个事务名额，给导入、心跳和写入留出空间。耗时的代码和搜索查询不进此队列。
pub(crate) fn metadata_read(method: &str) -> bool {
    matches!(
        method,
        "profile"
            | "get_user_preferences"
            | "get_repository"
            | "get_preference"
            | "list_organizations"
            | "list_members"
            | "health"
    )
}

pub(crate) struct MetadataReads {
    active: Arc<Semaphore>,
    waiting: Semaphore,
}

impl Default for MetadataReads {
    fn default() -> Self {
        Self {
            active: Arc::new(Semaphore::new(16)),
            waiting: Semaphore::new(128),
        }
    }
}

impl MetadataReads {
    pub(crate) async fn acquire(&self) -> Result<OwnedSemaphorePermit, Status> {
        if let Ok(permit) = self.active.clone().try_acquire_owned() {
            return Ok(permit);
        }
        let _waiting = self.waiting.try_acquire().map_err(|_| full())?;
        tokio::time::timeout(Duration::from_secs(1), self.active.clone().acquire_owned())
            .await
            .map_err(|_| full())?
            .map_err(|_| full())
    }
}

// 仅显式标注、且业务操作无法跨仓写入的路由允许按仓并行。
macro_rules! target {
    ($request:ident, repo) => {
        Some(Scope::Repository($request.get_ref().repo.clone()))
    };
    ($request:ident, files) => {
        $request
            .get_ref()
            .files
            .first()
            .map(|file| Scope::Repository(file.repo.clone()))
    };
    // Profile 同时负责读资料和改名。带键请求仍由原写入路径检查是否支持幂等。
    ($request:ident, profile) => {
        $request
            .get_ref()
            .display
            .is_empty()
            .then_some(Scope::ProfileRead)
    };
    ($request:ident) => {
        None
    };
}

// 请求流和响应流共用来源校验，开流失败也要返回相同的协议元数据。
macro_rules! transport_call {
    ($app:ident, $req:ident, $handler:path, $finish:ident) => {{
        let id = protocol::request_id(&$req);
        let result = async {
            $app.peer(&$req)?;
            $handler($app, $req).await
        }
        .await;
        protocol::$finish(result, &id)
    }};
}

macro_rules! routes {
    ($($module:ident::$method:ident ($input:ty) -> $reply:ty $([$scope:ident])?;)*) => {
        // 直接沿用 RPC 签名，新增可重放的写入无需再维护一份响应类型表。
        pub(crate) fn result_type(method: &str) -> &'static str {
            match method {
                "verify_repository" => "opengit.v1.Empty",
                $(stringify!($method) => concat!("opengit.v1.", stringify!($reply)),)*
                _ => "",
            }
        }

        #[tonic::async_trait]
        impl OpenGit for App {
            $(
                async fn $method(&self, request: Request<$input>) -> Result<Response<$reply>, Status> {
                    let scope = target!(request $(, $scope)?);
                    let id = protocol::request_id(&request);
                    let result = self.monitor.measure(self.rpc_scoped(request, stringify!($method), crate::$module::$method, scope)).await;
                    protocol::finish(result, &id)
                }
            )*

            async fn verify_repository(&self, req: Request<Repo>) -> Result<Response<Empty>, Status> {
                let id = protocol::request_id(&req);
                protocol::finish(self.monitor.measure(crate::collaboration::verify_repository(self, req)).await, &id)
            }

            async fn test_object_storage(&self, req: Request<ObjectStoragePatch>) -> Result<Response<Empty>, Status> {
                let id = protocol::request_id(&req);
                protocol::finish(self.monitor.measure(crate::object_storage::test(self, req)).await, &id)
            }

            async fn update_object_storage_settings(&self, req: Request<ObjectStoragePatch>) -> Result<Response<ObjectStorageSettings>, Status> {
                let id = protocol::request_id(&req);
                protocol::finish(self.monitor.measure(crate::object_storage::update(self, req)).await, &id)
            }

            async fn send_test_email(&self, req: Request<TestEmailRequest>) -> Result<Response<Empty>, Status> {
                let request_id = protocol::request_id(&req);
                let result = self.monitor.measure(crate::mail::send_test_email(self, req)).await;
                protocol::finish(result, &request_id)
            }

            async fn create_backup(&self, req: Request<BackupRequest>) -> Result<Response<BackupResult>, Status> {
                let request_id = protocol::request_id(&req);
                let result = self.monitor.measure(crate::backup::run(self, req)).await;
                crate::protocol::finish(result, &request_id)
            }

            async fn run_maintenance(&self, req: Request<MaintenanceRequest>) -> Result<Response<MaintenanceReport>, Status> {
                let request_id = protocol::request_id(&req);
                let result = self.monitor.measure(crate::upkeep::run(self, req)).await;
                crate::protocol::finish(result, &request_id)
            }

            type GitStream = Stream<Frame>;
            type DownloadStream = Stream<Chunk>;
            type ArchiveStream = Stream<Chunk>;
            type ReadRawStream = Stream<RawChunk>;
            type SubscribeStream = Stream<Event>;
            type ExportStream = Stream<Chunk>;
            type DownloadLfsStream = Stream<Chunk>;

            async fn git(&self, req: Request<tonic::Streaming<Frame>>) -> Result<Response<Self::GitStream>, Status> {
                transport_call!(self, req, crate::transport::open, finish_stream)
            }
            async fn upload(&self, req: Request<tonic::Streaming<Chunk>>) -> Result<Response<Asset>, Status> {
                transport_call!(self, req, crate::releases::upload, finish)
            }
            async fn download(&self, req: Request<AssetKey>) -> Result<Response<Self::DownloadStream>, Status> {
                transport_call!(self, req, crate::releases::download, finish_stream)
            }
            async fn archive(&self, req: Request<CodeQuery>) -> Result<Response<Self::ArchiveStream>, Status> {
                transport_call!(self, req, crate::code::archive, finish_stream)
            }
            async fn read_raw(&self, req: Request<RawFileQuery>) -> Result<Response<Self::ReadRawStream>, Status> {
                transport_call!(self, req, crate::code::read_raw, finish_stream)
            }
            async fn subscribe(&self, req: Request<EventQuery>) -> Result<Response<Self::SubscribeStream>, Status> {
                transport_call!(self, req, crate::activity::subscribe, finish_stream)
            }
            async fn export(&self, req: Request<Repo>) -> Result<Response<Self::ExportStream>, Status> {
                transport_call!(self, req, crate::export::export, finish_stream)
            }
            async fn download_lfs(&self, req: Request<LfsFileQuery>) -> Result<Response<Self::DownloadLfsStream>, Status> {
                transport_call!(self, req, crate::lfs::download_file, finish_stream)
            }
            async fn upload_issue_attachment(&self, req: Request<tonic::Streaming<IssueAttachmentChunk>>) -> Result<Response<IssueAttachment>, Status> {
                transport_call!(self, req, crate::issue_attachments::upload, finish)
            }
            type DownloadIssueAttachmentStream = Stream<Chunk>;
            async fn download_issue_attachment(&self, req: Request<IssueAttachmentKey>) -> Result<Response<Self::DownloadIssueAttachmentStream>, Status> {
                transport_call!(self, req, crate::issue_attachments::download, finish_stream)
            }
        }
    }
}
routes! {
passwords::password_login(PasswordCredentials) -> Credential;
two_factor::begin_password_login(PasswordCredentials) -> PasswordLoginResult;
two_factor::complete_password_login(TwoFactorLogin) -> Credential;
two_factor::get_two_factor_status(Empty) -> TwoFactorStatus;
two_factor::begin_two_factor_setup(TwoFactorSetupRequest) -> TwoFactorSetup;
two_factor::confirm_two_factor_setup(TwoFactorCode) -> TwoFactorRecoveryCodes;
two_factor::disable_two_factor(TwoFactorDisable) -> Empty;
passwords::register(PasswordCredentials) -> Credential;
account_security::register_with_email_verification(PasswordCredentials) -> EmailActionResult;
account_security::request_account_email_verification(Empty) -> EmailActionResult;
account_security::verify_account_email(EmailAction) -> EmailActionResult;
account_security::request_password_reset(PasswordResetRequest) -> Empty;
account_security::complete_password_reset(PasswordResetCompletion) -> PasswordResetResult;
passwords::change_password(PasswordChange) -> Empty;
registration::get_registration_policy(Empty) -> RegistrationPolicy;
registration::update_registration_policy(RegistrationPolicy) -> RegistrationPolicy;
monitor::get_monitoring(Empty) -> Monitoring;
forum::create_forum_category(ForumCategory) -> ForumCategory;
forum::list_forum_categories(Repo) -> ForumCategories;
forum::delete_forum_category(ForumCategory) -> Empty;
forum::create_forum_topic(NewForumTopic) -> ForumTopic;
forum::get_forum_topic(ForumKey) -> ForumTopic;
forum::list_forum_topics(ForumQuery) -> ForumTopics;
forum::update_forum_topic(ForumTopicPatch) -> ForumTopic;
forum::delete_forum_topic(ForumTopicDelete) -> Empty;
forum::create_forum_reply(NewForumReply) -> ForumReply;
forum::list_forum_replies(ForumReplyQuery) -> ForumReplies;
forum::update_forum_reply(ForumReplyPatch) -> ForumReply;
forum::delete_forum_reply(ForumReplyDelete) -> Empty;
wiki::put_wiki_page(WikiEdit) -> WikiPage;
wiki::get_wiki_page(WikiKey) -> WikiPage;
wiki::delete_wiki_page(WikiKey) -> WikiPage;
wiki::restore_wiki_page(WikiRestore) -> WikiPage;
wiki::list_wiki_pages(WikiQuery) -> WikiPages;
wiki::list_wiki_history(WikiHistoryQuery) -> WikiHistory;
history::import_history(HistoryBatch) -> HistoryResult;
history::list_history_mappings(HistoryQuery) -> HistoryMappings;
policy::set_ref_rule(RefRule) -> RefRule;
policy::get_ref_policy(RefTarget) -> RefPolicy;
keys::rotate_deploy_key(DeployKey) -> DeployKey;
policy::list_ref_rules(Repo) -> RefRules;
keys::add_deploy_key(DeployKey) -> DeployKey;
keys::delete_deploy_key(DeployKey) -> Empty;
keys::list_deploy_keys(Repo) -> DeployKeys;
keys::set_ssh_key_expiry(DeployKey) -> DeployKey;
keys::list_key_usage(Empty) -> DeployKeys;
signatures::verify_signature(CodeQuery) -> SignatureInfo;
policy::merge_preview(ItemKey) -> Commit;
projects::create_project(NewProject) -> Project;
projects::get_project(ProjectKey) -> Project;
projects::list_projects(ProjectQuery) -> Projects;
projects::admin_list_projects(AdminProjectQuery) -> AdminProjects;
projects::admin_create_project(NewProject) -> Project;
projects::admin_update_project(ProjectPatch) -> Project;
projects::admin_delete_project(AdminProjectDelete) -> Empty;
projects::update_project(ProjectPatch) -> Project;
projects::delete_project(ProjectKey) -> Empty;
projects::list_project_columns(ProjectKey) -> ProjectColumns;
projects::create_project_column(NewProjectColumn) -> ProjectColumn;
projects::update_project_column(ProjectColumnPatch) -> ProjectColumn;
projects::delete_project_column(ProjectColumnKey) -> Empty;
iterations::list_project_iterations(ProjectKey) -> ProjectIterations;
iterations::create_project_iteration(NewProjectIteration) -> ProjectIteration;
iterations::update_project_iteration(ProjectIterationPatch) -> ProjectIteration;
iterations::delete_project_iteration(ProjectIterationKey) -> Empty;
projects::list_project_items(ProjectItemsQuery) -> ProjectItems;
projects::add_project_item(ProjectItemInput) -> ProjectItem;
projects::update_project_item(ProjectItemPatch) -> ProjectItem;
projects::delete_project_item(ProjectItemKey) -> Empty;
identity::health(Empty) -> HealthInfo;
identity::get_capabilities(CapabilityQuery) -> CapabilitySet;
receipts::get_operation_receipt(OperationReceiptQuery) -> OperationReceipt;
identity::activate(Signup) -> Credential;
identity::invite(Login) -> Credential;
identity::accept_invite(Signup) -> Credential;
identity::profile(User) -> User [profile];
personal_profile::get_public_profile(ProfileQuery) -> PublicProfile;
personal_profile::update_public_profile(ProfilePatch) -> PublicProfile;
personal_profile::get_pinned_repositories(Empty) -> PinnedRepositories;
personal_profile::update_pinned_repositories(PinnedRepositories) -> PinnedRepositories;
personal_profile::get_home_layout(Empty) -> HomeLayout;
personal_profile::update_home_layout(HomeLayout) -> HomeLayout;
home_stats::get_home_stats(HomeStatsQuery) -> HomeStats;
identity::get_token_identity(Empty) -> TokenIdentity;
site_users::get_site_integration(Empty) -> SiteIntegration;
site_users::resolve_site_user(SiteUserRequest) -> SiteUser;
site_users::bind_site_user(SiteUserRequest) -> SiteUser;
site_users::unbind_site_user(SiteUserRequest) -> SiteUser;
site_users::list_site_user_mappings(SiteUserQuery) -> SiteUsers;
site_users::exchange_user_token(UserTokenRequest) -> Credential;
site_users::sync_project_member(SiteProjectMember) -> Empty;
user_preferences::get_user_preferences(Empty) -> UserPreferences;
user_preferences::update_user_preferences(UserPreferences) -> UserPreferences;
identity::randomize_avatar(Empty) -> User;
identity::get_avatars(AvatarQuery) -> AvatarSeeds;
object_storage::get_object_storage_settings(Empty) -> ObjectStorageSettings;
deployment::get_deployment_settings(Empty) -> DeploymentSettings;
deployment::update_deployment_settings(DeploymentPatch) -> DeploymentSettings;
system_settings::get_system_settings(Empty) -> SystemSettings;
system_settings::update_system_settings(SystemSettings) -> SystemSettings;
system_settings::get_event_stream_limits(Empty) -> EventStreamLimits;
mail::get_mail_settings(Empty) -> MailSettings;
mail::update_mail_settings(MailSettings) -> MailSettings;
account_email::get_account_email(Empty) -> AccountEmail;
account_email::update_account_email(AccountEmail) -> AccountEmail;
mail::get_email_preferences(Empty) -> EmailPreferences;
mail::update_email_preferences(EmailPreferences) -> EmailPreferences;
mail::verify_email(EmailVerification) -> EmailPreferences;
identity::list_users(Page) -> Users;
admin_users::admin_list_users(Page) -> AdminUsers;
admin_repositories::admin_list_repositories(AdminRepositoryQuery) -> AdminRepositories;
admin_repositories::admin_create_repository(NewRepo) -> AdminRepository;
admin_repositories::admin_update_repository(AdminRepositoryPatch) -> AdminRepository;
admin_repositories::admin_set_repository_deleted(AdminRepositoryDeletion) -> AdminRepository;
admin_users::admin_create_user(AdminCreateUserRequest) -> User;
admin_users::admin_set_user_role(AdminUserRole) -> User;
admin_users::set_disabled(User) -> Empty;
admin_users::admin_delete_user(Login) -> Empty;
identity::mint_token(TokenSpec) -> Credential;
identity::prepare_service_token_rotation(ServiceTokenRequest) -> Credential;
identity::rotate_service_token(ServiceTokenRotation) -> Empty;
identity::list_tokens(Empty) -> Tokens;
identity::revoke_token(Key) -> Empty;
keys::add_ssh_key(NewSshKey) -> SshKey;
keys::list_ssh_keys(Empty) -> SshKeys;
keys::delete_ssh_key(Key) -> Empty;
identity::create_organization(Org) -> Org;
identity::list_organizations(Empty) -> Orgs;
identity::admin_list_organizations(AdminOrganizationQuery) -> AdminOrganizations;
identity::admin_get_organization(Org) -> AdminOrganization;
org::admin_update_organization(AdminOrgUpdate) -> Org;
org::admin_delete_organization(Org) -> Empty;
org::update_organization(OrgUpdate) -> Org;
org::rename_organization(OrgRename) -> Org;
org::delete_organization(Org) -> Empty;
identity::set_member(Member) -> Empty;
identity::list_members(Org) -> Members;
identity::set_team_member(Member) -> Empty;
teams::set_team_parent(TeamParent) -> Empty;
teams::set_org_default(OrgDefault) -> Empty;
teams::get_org_policy(Org) -> OrgPolicy;
org::get_org_notification_settings(Org) -> OrgNotificationSettings;
org::update_org_notification_settings(OrgNotificationSettings) -> OrgNotificationSettings;
repos::create_repository(NewRepo) -> Repository;
import_grants::authorize_repository_import(RepositoryImportRequest) -> Credential;
import_grants::revoke_repository_import(Key) -> Empty;
repos::get_repository(Repo) -> Repository;
repository_stats::get_repository_code_stats(Repo) -> RepositoryCodeStats [repo];
repos::list_repositories(Page) -> Repositories;
repos::update_repository(RepoPatch) -> Repository;
repos::transfer_repository(Transfer) -> Repository;
repos::set_collaborator(Grant) -> Empty;
path_rules::set_path_rule(PathRule) -> PathRule;
path_rules::list_path_rules(Repo) -> PathRules;
repos::list_collaborators(Repo) -> Grants;
repos::set_rules(Rules) -> Repository;
repos::delete_repository(Repo) -> Empty;
repos::restore_repository(Repo) -> Repository;
repos::purge_repository(Repo) -> Empty;
code::read_code(CodeQuery) -> CodeData;
discovery::search_code(CodeSearch) -> SearchResults;
discovery::search_resources(SearchResourcesRequest) -> SearchResourcesResults;
discovery::search_symbols(SearchSymbolsRequest) -> SearchSymbolsResults;
search_index_api::get_search_index_status(SearchIndexQuery) -> SearchIndexStatuses;
search_index_api::rebuild_search_index(SearchIndexRebuild) -> SearchIndexRebuildResult;
saved::save_search(SavedSearch) -> SavedSearch;
saved::get_saved_search(SearchKey) -> SavedSearch;
saved::list_saved_searches(SearchPage) -> SavedSearches;
saved::run_saved_search(SearchRun) -> SearchResults;
saved::run_saved_resources_search(SearchResourcesRun) -> SearchResourcesResults;
saved::delete_saved_search(SearchKey) -> Empty;
discovery::compare_versions(VersionComparisonQuery) -> VersionComparison;
code::commit_file(FileChange) -> Commit [repo];
code::commit_files(FileBatch) -> Commit [files];
code::apply_commit(CommitAction) -> Commit [repo];
collaboration::fork_repository(ForkSpec) -> Repository;
collaboration::sync_fork(Repo) -> Repository;
collaboration::cross_merge(CrossSpec) -> Item;
collaboration::refresh_cross_merge(CrossUpdate) -> Item;
merge::merge_with(MergePlan) -> Item;
merge::cancel_merge(ItemKey) -> Empty;
queue::list_merge_queue(MergeQueueQuery) -> MergeQueue;
queue::retry_merge(ItemKey) -> Empty;

collaboration::restore_ref(RefChange) -> Commit;
collaboration::list_deleted_refs(Repo) -> DeletedRefs;
code::change_ref(RefChange) -> Commit [repo];
issues::put_label(Label) -> Label [repo];
issues::put_milestone(Milestone) -> Milestone [repo];
issues::list_metadata(Repo) -> Metadata;
issues::list_issue_assignees(IssueAssigneeQuery) -> IssueAssignees;
issues::create_issue(NewItem) -> Item [repo];
issues::get_item(ItemKey) -> Item;
issues::update_item(EditItem) -> Item [repo];
issues::set_assignees(Assignment) -> Item [repo];
relations::set_relation(IssueRelation) -> Empty;
relations::list_relations(ItemKey) -> IssueRelations;
issues::list_items(Filter) -> Items;
issues::comment(Discussion) -> Discussion [repo];
issues::resolve_discussion(Discussion) -> Discussion [repo];
issues::delete_comment(Discussion) -> Empty [repo];
issues::list_comments(ItemKey) -> Discussions;
discussion_pages::list_comment_page(DiscussionQuery) -> DiscussionPage;
issue_attachments::bind_issue_attachments(IssueAttachmentBinding) -> IssueAttachments [repo];
issue_attachments::list_issue_attachments(ItemKey) -> IssueAttachments;
issues::timeline(ItemKey) -> Events;
merge::create_merge_request(NewItem) -> Item;
merge::review(Decision) -> Decision [repo];
merge::unapprove(Decision) -> Empty [repo];
merge::list_reviews(ItemKey) -> Decisions;
review_history::list_review_page(ReviewPageQuery) -> ReviewPage;
merge::list_review_history(ReviewHistoryQuery) -> ReviewHistory;
merge::report_check(Check) -> Check [repo];
merge::list_checks(CodeQuery) -> Checks;
merge::list_merge_versions(ItemKey) -> MergeVersions;
merge::merge_status(ItemKey) -> Eligibility;
merge::merge(MergeSpec) -> Item;
releases::create_release(Release) -> Release;
releases::update_release(Release) -> Release;
releases::delete_release(ReleaseKey) -> Empty;
releases::get_release(ReleaseKey) -> Release;
releases::list_releases(Repo) -> Releases;
releases::list_assets(ReleaseKey) -> Assets;
discovery::generate_release_notes(ReleaseKey) -> ReleaseNotes;
discovery::get_release_provenance(ReleaseKey) -> ReleaseProvenance;
releases::delete_asset(AssetKey) -> Empty;
activity::set_preference(Preference) -> Preference;
activity::get_preference(Repo) -> Preference;
webhooks::list_webhooks(Repo) -> Webhooks;
webhooks::create_webhook(WebhookInput) -> Webhook;
webhooks::update_webhook(WebhookInput) -> Webhook;
webhooks::delete_webhook(WebhookKey) -> Empty;
activity::list_events(EventQuery) -> Events;
activity::list_notifications(Inbox) -> Notifications;
activity::mark_read(Inbox) -> Empty;
security::list_access_log(Page) -> Events;
activity::audit(EventQuery) -> Events;
activity::stats(Empty) -> HealthInfo;
platform_tasks::submit_platform_task(PlatformTaskSubmit) -> PlatformTask;
platform_tasks::get_platform_task(PlatformTaskKey) -> PlatformTask;
platform_tasks::list_platform_tasks(PlatformTaskQuery) -> PlatformTasks;
platform_tasks::cancel_platform_task(PlatformTaskKey) -> PlatformTask;
platform_tasks::retry_platform_task(PlatformTaskKey) -> PlatformTask;
platform_tasks::claim_platform_task(PlatformTaskClaimRequest) -> PlatformTaskClaim;
platform_tasks::renew_platform_task(PlatformTaskLease) -> PlatformTaskMutation;
platform_tasks::release_platform_task(PlatformTaskLease) -> PlatformTaskMutation;
platform_tasks::complete_platform_task(PlatformTaskLease) -> PlatformTaskMutation;
platform_tasks::fail_platform_task(PlatformTaskFailure) -> PlatformTaskMutation;
platform_tasks::is_platform_task_cancelled(PlatformTaskLease) -> PlatformTaskMutation;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn metadata_queue_is_bounded_and_releases_cancelled_waiters() {
        let reads = MetadataReads {
            active: Arc::new(Semaphore::new(1)),
            waiting: Semaphore::new(1),
        };
        let active = reads.acquire().await.unwrap();
        {
            let next = reads.acquire();
            tokio::pin!(next);
            tokio::select! {
                biased;
                _ = &mut next => panic!("no active slot"),
                _ = tokio::task::yield_now() => {}
            }
            assert_eq!(reads.waiting.available_permits(), 0);
            assert_eq!(
                reads.acquire().await.unwrap_err().code(),
                tonic::Code::ResourceExhausted
            );
        }
        assert_eq!(reads.waiting.available_permits(), 1);
        assert_eq!(
            reads.acquire().await.unwrap_err().code(),
            tonic::Code::ResourceExhausted
        );
        assert_eq!(reads.waiting.available_permits(), 1);
        let (admitted, ()) = tokio::join!(reads.acquire(), async { drop(active) });
        drop(admitted.unwrap());
        assert_eq!(reads.active.available_permits(), 1);
    }
}
