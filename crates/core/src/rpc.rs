// [INPUT]: Protobuf 服务 trait 与各领域方法
// [OUTPUT]: OpenGit 服务实现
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
                crate::transport::open(self, req).await
            }
            async fn upload(&self, req: Request<tonic::Streaming<Chunk>>) -> Result<Response<Asset>, Status> {
                crate::releases::upload(self, req).await
            }
            async fn download(&self, req: Request<AssetKey>) -> Result<Response<Self::DownloadStream>, Status> {
                crate::releases::download(self, req).await
            }
            async fn archive(&self, req: Request<CodeQuery>) -> Result<Response<Self::ArchiveStream>, Status> {
                crate::code::archive(self, req).await
            }
            async fn subscribe(&self, req: Request<EventQuery>) -> Result<Response<Self::SubscribeStream>, Status> {
                crate::activity::subscribe(self, req).await
            }
            async fn export(&self, req: Request<Repo>) -> Result<Response<Self::ExportStream>, Status> {
                crate::activity::export(self, req).await
            }
        }
    }
}
routes! {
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
identity::set_member(Member) -> Empty;
identity::list_members(Org) -> Members;
identity::set_team_member(Member) -> Empty;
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
code::commit_file(FileChange) -> Commit;
code::change_ref(RefChange) -> Commit;
issues::put_label(Label) -> Label;
issues::put_milestone(Milestone) -> Milestone;
issues::list_metadata(Repo) -> Metadata;
issues::create_issue(NewItem) -> Item;
issues::get_item(ItemKey) -> Item;
issues::update_item(EditItem) -> Item;
issues::list_items(Filter) -> Items;
issues::comment(Discussion) -> Discussion;
issues::list_comments(ItemKey) -> Discussions;
issues::timeline(ItemKey) -> Events;
merge::create_merge_request(NewItem) -> Item;
merge::review(Decision) -> Decision;
merge::list_reviews(ItemKey) -> Decisions;
merge::report_check(Check) -> Check;
merge::list_checks(CodeQuery) -> Checks;
merge::merge_status(ItemKey) -> Eligibility;
merge::merge(MergeSpec) -> Item;
releases::create_release(Release) -> Release;
releases::update_release(Release) -> Release;
releases::delete_release(ReleaseKey) -> Empty;
releases::get_release(ReleaseKey) -> Release;
releases::list_releases(Repo) -> Releases;
releases::list_assets(ReleaseKey) -> Assets;
releases::delete_asset(AssetKey) -> Empty;
activity::set_preference(Preference) -> Preference;
activity::get_preference(Repo) -> Preference;
activity::list_events(EventQuery) -> Events;
activity::list_notifications(Inbox) -> Notifications;
activity::mark_read(Inbox) -> Empty;
activity::audit(EventQuery) -> Events;
activity::stats(Empty) -> HealthInfo;
}
