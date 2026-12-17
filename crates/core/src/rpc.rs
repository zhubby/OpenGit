// [INPUT]: Protobuf 服务 trait 与各领域方法
// [OUTPUT]: OpenGit 服务实现，包含 Issue 指派和关联操作
// [POS]: 单次调用统一进入事务执行器，流式调用独立控制背压
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{store::*, transport::Stream};
use opengit_proto::api::open_git_server::OpenGit;

macro_rules! routes {
    ($($module:ident::$method:ident ($input:ty) -> $reply:ty;)*) => {
        #[tonic::async_trait]
        impl OpenGit for App {
            $(
                async fn $method(&self, request: Request<$input>) -> Result<Response<$reply>, Status> {
                    self.rpc(request, stringify!($method), crate::$module::$method).await
                }
            )*

            type GitStream = Stream<Frame>;
            type DownloadStream = Stream<Chunk>;
            type ArchiveStream = Stream<Chunk>;
            type SubscribeStream = Stream<Event>;
            type ExportStream = Stream<Chunk>;

            async fn git(&self, req: Request<tonic::Streaming<Frame>>) -> Result<Response<Self::GitStream>, Status> {
                self.peer(&req)?;
                crate::transport::open(self, req).await
            }
            async fn upload(&self, req: Request<tonic::Streaming<Chunk>>) -> Result<Response<Asset>, Status> {
                self.peer(&req)?;
                crate::releases::upload(self, req).await
            }
            async fn download(&self, req: Request<AssetKey>) -> Result<Response<Self::DownloadStream>, Status> {
                self.peer(&req)?;
                crate::releases::download(self, req).await
            }
            async fn archive(&self, req: Request<CodeQuery>) -> Result<Response<Self::ArchiveStream>, Status> {
                self.peer(&req)?;
                crate::code::archive(self, req).await
            }
            async fn subscribe(&self, req: Request<EventQuery>) -> Result<Response<Self::SubscribeStream>, Status> {
                self.peer(&req)?;
                crate::activity::subscribe(self, req).await
            }
            async fn export(&self, req: Request<Repo>) -> Result<Response<Self::ExportStream>, Status> {
                self.peer(&req)?;
                crate::activity::export(self, req).await
            }
        }
    }
}
routes! {
policy::set_ref_rule(RefRule) -> RefRule;
policy::list_ref_rules(Repo) -> RefRules;
keys::add_deploy_key(DeployKey) -> DeployKey;
keys::delete_deploy_key(DeployKey) -> Empty;
keys::list_deploy_keys(Repo) -> DeployKeys;
keys::set_ssh_key_expiry(DeployKey) -> DeployKey;
keys::list_key_usage(Empty) -> DeployKeys;
signatures::verify_signature(CodeQuery) -> SignatureInfo;
policy::merge_preview(ItemKey) -> Commit;
identity::health(Empty) -> HealthInfo;
identity::activate(Signup) -> Credential;
identity::invite(Login) -> Credential;
identity::accept_invite(Signup) -> Credential;
identity::profile(User) -> User;
identity::list_users(Page) -> Users;
identity::set_disabled(User) -> Empty;
identity::mint_token(TokenSpec) -> Credential;
identity::list_tokens(Empty) -> Tokens;
identity::revoke_token(Key) -> Empty;
keys::add_ssh_key(NewSshKey) -> SshKey;
keys::list_ssh_keys(Empty) -> SshKeys;
keys::delete_ssh_key(Key) -> Empty;
identity::create_organization(Org) -> Org;
identity::list_organizations(Empty) -> Orgs;
org::rename_organization(OrgRename) -> Org;
org::delete_organization(Org) -> Empty;
identity::set_member(Member) -> Empty;
identity::list_members(Org) -> Members;
identity::set_team_member(Member) -> Empty;
teams::set_team_parent(TeamParent) -> Empty;
teams::set_org_default(OrgDefault) -> Empty;
teams::get_org_policy(Org) -> OrgPolicy;
repos::create_repository(NewRepo) -> Repository;
repos::get_repository(Repo) -> Repository;
repos::list_repositories(Page) -> Repositories;
repos::update_repository(RepoPatch) -> Repository;
repos::transfer_repository(Transfer) -> Repository;
repos::set_collaborator(Grant) -> Empty;
repos::list_collaborators(Repo) -> Grants;
repos::set_rules(Rules) -> Repository;
repos::delete_repository(Repo) -> Empty;
repos::restore_repository(Repo) -> Repository;
repos::purge_repository(Repo) -> Empty;
code::read_code(CodeQuery) -> CodeData;
discovery::search_code(CodeSearch) -> SearchResults;
discovery::compare_versions(VersionComparisonQuery) -> VersionComparison;
code::commit_file(FileChange) -> Commit;
code::commit_files(FileBatch) -> Commit;
code::apply_commit(CommitAction) -> Commit;
collaboration::fork_repository(ForkSpec) -> Repository;
collaboration::sync_fork(Repo) -> Repository;
collaboration::cross_merge(CrossSpec) -> Item;
merge::merge_with(MergePlan) -> Item;
merge::cancel_merge(ItemKey) -> Empty;
collaboration::verify_repository(Repo) -> Empty;
collaboration::restore_ref(RefChange) -> Commit;
collaboration::list_deleted_refs(Repo) -> DeletedRefs;
code::change_ref(RefChange) -> Commit;
issues::put_label(Label) -> Label;
issues::put_milestone(Milestone) -> Milestone;
issues::list_metadata(Repo) -> Metadata;
issues::create_issue(NewItem) -> Item;
issues::get_item(ItemKey) -> Item;
issues::update_item(EditItem) -> Item;
issues::set_assignees(Assignment) -> Item;
relations::set_relation(IssueRelation) -> Empty;
relations::list_relations(ItemKey) -> IssueRelations;
issues::list_items(Filter) -> Items;
issues::comment(Discussion) -> Discussion;
issues::list_comments(ItemKey) -> Discussions;
issues::timeline(ItemKey) -> Events;
merge::create_merge_request(NewItem) -> Item;
merge::review(Decision) -> Decision;
merge::list_reviews(ItemKey) -> Decisions;
merge::report_check(Check) -> Check;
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
activity::list_events(EventQuery) -> Events;
activity::list_notifications(Inbox) -> Notifications;
activity::mark_read(Inbox) -> Empty;
security::list_access_log(Page) -> Events;
activity::audit(EventQuery) -> Events;
activity::stats(Empty) -> HealthInfo;
}
