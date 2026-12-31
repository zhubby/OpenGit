# [INPUT]: 一次性回环服务、测试账号及公开 gRPC 协议。
# [OUTPUT]: 旧程序建立的 Git、LFS、账号、权限、协作与附件，以及升级、回退、恢复和重新降权后的实际回读。
# [POS]: 用于 test-upgrade.py 和 test-cross-platform-restore.py，凭据不写入报告或命令行。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import base64
import hashlib
import hmac
from http.client import HTTPConnection
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time

import grpc


def require(ok, what):
    if not ok:
        raise RuntimeError(what)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_rejected(action, *codes):
    try:
        action()
    except grpc.RpcError as error:
        require(error.code() in codes, f"unexpected RPC rejection {error.code()}")
    else:
        raise RuntimeError("unexpected successful RPC")


def totp(secret):
    raw = base64.b32decode(secret + "=" * (-len(secret) % 8))
    step = (int(time.time()) // 30).to_bytes(8, "big")
    digest = hmac.digest(raw, step, "sha1")
    index = digest[-1] & 15
    return f"{(int.from_bytes(digest[index:index+4], 'big') & 0x7fffffff) % 1000000:06}"


class Fixture:
    def __init__(self, fmt, msg, engine):
        self.defer_bind = fmt == 33 and engine == "postgres"
        self.fmt = fmt
        self.msg = msg
        self.bootstrap = secrets.token_hex(32)
        self.password = secrets.token_hex(24)
        self.asset = secrets.token_bytes(4096)
        self.lfs = secrets.token_bytes(8192)
        self.attachments = {}
        self.emails = None
        self.report = {"sourceSchema": fmt}

    def call(self, name, payload, token=None, key=None):
        metadata = []
        if token:
            metadata.append(("authorization", "Bearer " + token))
        if key:
            metadata.append(("idempotency-key", key))
        return getattr(self.stub, name)(payload, timeout=15, metadata=metadata)

    def owner(self, method, kind="Empty", **values):
        return self.call(method, self.msg(kind, **values), self.token)

    def git(self, cwd, *args):
        env = dict(
            PATH=os.pathsep.join((str(self.binary), os.environ["PATH"])),
            GIT_CONFIG_NOSYSTEM="1",
            GIT_CONFIG_GLOBAL="/dev/null",
            GIT_TERMINAL_PROMPT="0",
            OPENGIT_CONFIG_DIR=str(Path(cwd) / ".og"),
            OPENGIT_HOST=self.host,
            OPENGIT_TOKEN=self.token,
            OPENGIT_PLAINTEXT="1",
        )
        return subprocess.check_output(
            [
                "git",
                "-c",
                "user.name=Alice",
                "-c",
                "user.email=alice@example.com",
                *args,
            ],
            env=env,
            cwd=cwd,
            text=True,
            timeout=45,
        ).strip()

    def lfs_request(self, method):
        conn = HTTPConnection(self.http, timeout=15)
        auth = base64.b64encode(f"alice:{self.token}".encode()).decode()
        try:
            conn.request(
                method,
                f"/alice/demo.git/info/lfs/objects/{sha(self.lfs)}",
                body=self.lfs if method == "PUT" else b"",
                headers={"Authorization": "Basic " + auth},
            )
            response = conn.getresponse()
            require(response.status == 200, f"LFS {method}: {response.status}")
            if method == "GET":
                require(response.read() == self.lfs, "LFS bytes")
        finally:
            conn.close()

    def add_attachment(self, comment):
        body = secrets.token_bytes(8192)
        meta = self.msg(
            "IssueAttachmentUpload", repo=self.repo, name="blob.txt", size=len(body)
        )
        item = self.call(
            "UploadIssueAttachment",
            iter(
                [
                    self.msg("IssueAttachmentChunk", meta=meta),
                    self.msg("IssueAttachmentChunk", data=body),
                ]
            ),
            self.token,
        )
        self.attachments[item.id] = (comment, body)
        if self.defer_bind:
            # 6a714a9 的 json_build_object 不能按 TEXT 反序列化。旧版上传成功，
            # 绑定事务会回滚，待格式 35 再绑定同一附件，禁止直接改旧库。
            check_rejected(
                lambda: self.bind(item.id, comment), grpc.StatusCode.INTERNAL
            )
        else:
            self.bind(item.id, comment)

    def bind(self, key, comment):
        self.owner(
            "BindIssueAttachments",
            "IssueAttachmentBinding",
            repo=self.repo,
            number=1,
            comment=comment,
            ids=[key],
        )

    def seed(self):
        self.token = self.original = self.call(
            "Activate",
            self.msg(
                "Signup",
                login="alice",
                secret=self.bootstrap,
                email="alice@example.com",
            ),
        ).token
        self.bob = self.call(
            "Register",
            self.msg(
                "PasswordCredentials",
                login="bob",
                password=self.password,
                email="bob@example.com",
            ),
        ).token
        self.repo = self.owner("CreateRepository", "NewRepo", name="demo").id
        self.other = self.owner(
            "CreateRepository", "NewRepo", name="other", public=True
        ).id
        self.owner("SetCollaborator", "Grant", repo=self.repo, login="bob", role=3)
        self.owner("Invite", "Login", login="pending")
        with tempfile.TemporaryDirectory() as directory:
            key = Path(directory) / "test"
            subprocess.run(
                ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key],
                check=True,
                timeout=15,
            )
            self.key = self.owner(
                "AddSshKey",
                "NewSshKey",
                title="upgrade",
                public_key=key.with_suffix(".pub").read_text(),
            ).id
        profile = self.owner(
            "UpdatePublicProfile", "ProfilePatch", version=1, bio="upgrade bio"
        )
        self.owner(
            "UpdatePinnedRepositories",
            "PinnedRepositories",
            repositories=[self.repo],
            version=profile.version,
        )
        layout = self.owner("GetHomeLayout")
        self.blocks = list(reversed(layout.blocks))
        self.owner(
            "UpdateHomeLayout", "HomeLayout", blocks=self.blocks, version=layout.version
        )
        self.lfs_request("PUT")
        with tempfile.TemporaryDirectory() as path:
            self.git(path, "init", "-q", "-b", "main")
            (Path(path) / "file.txt").write_text("upgrade_marker_line\n")
            (Path(path) / "asset.bin").write_text(
                f"version https://git-lfs.github.com/spec/v1\noid sha256:{sha(self.lfs)}\nsize {len(self.lfs)}\n"
            )
            self.git(path, "add", ".")
            self.git(path, "commit", "-qm", "initial")
            self.oid = self.git(path, "rev-parse", "HEAD")
            self.git(path, "checkout", "-qb", "topic")
            (Path(path) / "file.txt").write_text("topic\n")
            self.git(path, "commit", "-qam", "topic")
            self.tip = self.git(path, "rev-parse", "HEAD")
            self.git(
                path, "push", "-q", f"opengit://{self.host}/alice/demo", "main", "topic"
            )
        self.new_issue = self.msg("NewItem", repo=self.repo, title="upgrade issue")
        item = self.call(
            "CreateIssue", self.new_issue, self.token, key="before-upgrade"
        )
        require(item.number == 1, "first issue")
        self.comment = self.owner(
            "Comment", "Discussion", repo=self.repo, number=1, body="upgrade comment"
        ).id
        mr = self.owner(
            "CreateMergeRequest",
            "NewItem",
            repo=self.repo,
            title="upgrade MR",
            head="topic",
            base="main",
        )
        self.mr = mr.number
        self.call(
            "Review",
            self.msg(
                "Decision",
                repo=self.repo,
                number=self.mr,
                head=self.tip,
                verdict="approve",
            ),
            self.bob,
        )
        rel = self.owner(
            "CreateRelease",
            "Release",
            repo=self.repo,
            tag="v1",
            target="main",
            name="upgrade release",
            draft=True,
        )
        upload = self.msg(
            "Asset", repo=self.repo, tag="v1", name="release.txt", size=len(self.asset)
        )
        asset = self.call(
            "Upload",
            iter([self.msg("Chunk", meta=upload), self.msg("Chunk", data=self.asset)]),
            self.token,
        )
        self.asset_id = asset.id
        rel.draft = False
        self.call("UpdateRelease", rel, self.token)
        if self.fmt == 33:
            self.add_attachment(0)
            self.add_attachment(self.comment)
            self.owner(
                "UpdateRegistrationPolicy", "RegistrationPolicy", mode="invite_only"
            )
            setup = self.call(
                "BeginTwoFactorSetup",
                self.msg("TwoFactorSetupRequest", password=self.password),
                self.bob,
            )
            codes = self.call(
                "ConfirmTwoFactorSetup",
                self.msg("TwoFactorCode", code=totp(setup.secret)),
                self.bob,
            )
            self.codes = list(codes.codes)
        self.owner(
            "UpdateMailSettings",
            "MailSettings",
            enabled=True,
            host="127.0.0.1",
            port=1,
            security="tls",
            username="test",
            password=secrets.token_hex(32),
            sender="alice@example.com",
        )
        self.owner(
            "CreateWebhook",
            "WebhookInput",
            repo=self.repo,
            url="https://example.invalid/upgrade",
            events=["unused.fixture"],
            secret=secrets.token_hex(32),
            active=True,
        )
        if self.fmt == 28:
            # 仅向旧程序调用从历史提交生成的接口。当前契约不重新引入该功能。
            import snippets_pb2

            request = snippets_pb2.NewSnippet(
                repo=self.repo,
                title="export before upgrade",
                files=[snippets_pb2.SnippetFile(name="a.txt", content="old content")],
            )
            snippet = self.channel.unary_unary(
                "/opengit.v1.OpenGit/CreateSnippet",
                request_serializer=snippets_pb2.NewSnippet.SerializeToString,
                response_deserializer=snippets_pb2.Snippet.FromString,
            )(request, metadata=[("authorization", "Bearer " + self.token)], timeout=15)
            require(snippet.files == request.files, "legacy export")
            self.report["snippetExportSha256"] = sha(snippet.SerializeToString())
        latest = self.owner(
            "ListEvents", "EventQuery", repo=self.repo, latest=True, limit=1
        )
        self.cursor = dict(
            repo=self.repo, after=latest.events[-1].id, epoch=latest.epoch
        )
        self.report.update(
            lastRepositoryEvent=latest.events[-1].action,
            lastRepositoryEventId=latest.events[-1].id,
            mainOid=self.oid,
            topicOid=self.tip,
            releaseSha256=sha(self.asset),
            lfsSha256=sha(self.lfs),
            attachmentSha256=[sha(v) for _, v in self.attachments.values()],
        )

    def check_login(self, restored, schema):
        auth = self.msg("PasswordCredentials", login="bob", password=self.password)
        if self.fmt == 33 and not restored:
            start = self.call("BeginPasswordLogin", auth)
            require(
                start.requires_two_factor and not start.credential.token,
                "missing TOTP challenge",
            )
            token = self.call(
                "CompletePasswordLogin",
                self.msg(
                    "TwoFactorLogin", challenge=start.challenge, code=self.codes.pop()
                ),
            ).token
        else:
            token = self.call("PasswordLogin", auth).token
        if schema >= 33:
            require(
                self.call("GetTwoFactorStatus", self.msg("Empty"), token).enabled
                == (self.fmt == 33 and not restored),
                "TOTP state",
            )
            expected = "invite_only" if self.fmt == 33 else "open"
            require(
                self.owner("GetRegistrationPolicy").mode == expected,
                "registration policy",
            )
            emails = [
                self.call("GetAccountEmail", self.msg("Empty"), t)
                for t in [self.token, token]
            ]
            require(
                all(e.placeholder == (self.fmt == 28) for e in emails),
                "placeholder state",
            )
            current = tuple(e.email for e in emails)
            require(current[0] != current[1] and all(current), "non-unique email")
            if self.fmt == 33:
                require(
                    current == ("alice@example.com", "bob@example.com"), "email changed"
                )
            if self.emails is not None:
                require(current == self.emails, "email changed after restart")
            self.emails = current
        return token

    def check(self, schema, restored=False, after_repo_restore=False):
        token = self.check_login(restored, schema)
        repo = self.msg("Repo", repo=self.repo)
        keys = [key.id for key in self.owner("ListSshKeys").keys]
        require(keys == ([] if restored else [self.key]), "SSH keys")
        settings = self.owner("GetMailSettings")
        require(
            settings.enabled == settings.has_password == (not restored),
            "SMTP credentials",
        )
        hooks = self.call("ListWebhooks", repo, self.token).webhooks
        require(
            len(hooks) == 1
            and hooks[0].active != restored
            and hooks[0].needs_secret == restored,
            "webhook credentials",
        )
        if restored:
            check_rejected(
                lambda: self.owner("ListEvents", "EventQuery", **self.cursor),
                grpc.StatusCode.OUT_OF_RANGE,
            )
        else:
            events = self.owner("ListEvents", "EventQuery", **self.cursor)
            require(events.epoch == self.cursor["epoch"], "event epoch changed")
            if after_repo_restore:
                require(
                    any(
                        event.action == "repository.recovered"
                        and event.id > self.cursor["after"]
                        for event in events.events
                    ),
                    "recovery event",
                )
        require(
            self.call("GetRepository", repo, self.token).role == 5
            and self.call("GetRepository", repo, self.token).branch == "main",
            "repository owner and default branch",
        )
        require(
            self.call("GetRepository", repo, token).role
            == (1 if after_repo_restore else 3),
            "member role",
        )
        require(not self.call("GetRepository", repo, self.token).public, "visibility")
        require(
            self.owner("GetRepository", "Repo", repo=self.other).public,
            "other repository",
        )
        require(
            self.owner("GetPublicProfile", "ProfileQuery").bio == "upgrade bio",
            "profile",
        )
        require(
            list(self.owner("GetPinnedRepositories").repositories) == [self.repo],
            "pins",
        )
        require(list(self.owner("GetHomeLayout").blocks) == self.blocks, "layout")
        with tempfile.TemporaryDirectory() as path:
            self.git(path, "clone", "-q", f"opengit://{self.host}/alice/demo", "clone")
            require(
                self.git(path, "-C", "clone", "rev-parse", "HEAD") == self.oid,
                "clone HEAD",
            )
            require(
                self.git(path, "-C", "clone", "rev-parse", "origin/topic") == self.tip,
                "MR tip",
            )
        self.lfs_request("GET")
        issue = self.owner("GetItem", "ItemKey", repo=self.repo, number=1)
        require(issue.title == "upgrade issue", "issue")
        comments = self.owner(
            "ListComments", "ItemKey", repo=self.repo, number=1
        ).comments
        require(
            len(comments) == 1
            and comments[0].id == self.comment
            and comments[0].body == "upgrade comment",
            "comment",
        )
        require(
            self.owner("GetItem", "ItemKey", repo=self.repo, number=self.mr).title
            == "upgrade MR",
            "merge request",
        )
        reviews = self.owner(
            "ListReviews", "ItemKey", repo=self.repo, number=self.mr
        ).reviews
        require(
            len(reviews) == 1
            and reviews[0].head == self.tip
            and reviews[0].reviewer == "bob",
            "review history",
        )
        rel = self.owner("GetRelease", "ReleaseKey", repo=self.repo, tag="v1")
        require(rel.oid == self.oid and not rel.draft, "published release")
        data = self.owner(
            "Download", "AssetKey", repo=self.repo, tag="v1", name="release.txt"
        )
        require(b"".join(chunk.data for chunk in data) == self.asset, "release bytes")
        if self.defer_bind:
            require(
                not issue.attachments and not comments[0].attachments,
                "legacy bind rolled back",
            )
        elif self.attachments:
            for item, comment in [(issue, 0), (comments[0], self.comment)]:
                ids = [attachment.id for attachment in item.attachments]
                require(
                    ids
                    == [
                        k for k, (ref, _) in self.attachments.items() if ref == comment
                    ],
                    "attachment binding",
                )
            for key, (_, body) in self.attachments.items():
                chunks = self.owner(
                    "DownloadIssueAttachment",
                    "IssueAttachmentKey",
                    repo=self.repo,
                    id=key,
                )
                require(
                    b"".join(chunk.data for chunk in chunks) == body, "attachment bytes"
                )
        if schema == 35:
            if restored or after_repo_restore:
                rebuilt = self.owner(
                    "RebuildSearchIndex", "SearchIndexRebuild", repo=self.repo
                )
                require(rebuilt.submitted == 1, "search rebuild not scheduled")
            for _ in range(150):
                result = self.owner(
                    "SearchResources",
                    "SearchResourcesRequest",
                    repos=[self.repo],
                    query="upgrade_marker_line",
                    kinds=["code"],
                )
                if (
                    not result.index_lag
                    and len(result.results) == 1
                    and result.results[0].path == "file.txt"
                ):
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError("code index did not converge")
        if after_repo_restore:
            check_rejected(
                lambda: self.call(
                    "CreateIssue", self.new_issue, self.token, key="before-upgrade"
                ),
                grpc.StatusCode.ABORTED,
            )
        if restored:
            for old in (self.original, self.bob):
                check_rejected(
                    lambda: self.call("Profile", self.msg("User"), old),
                    grpc.StatusCode.UNAUTHENTICATED,
                )
            # 整库恢复带回备份时的写权限，须先按事故记录重新降权再解除回环限制。
            self.owner("SetCollaborator", "Grant", repo=self.repo, login="bob", role=1)
        if restored or after_repo_restore:
            require(self.call("GetRepository", repo, token).role == 1, "role recheck")
            assignment = self.msg(
                "Assignment",
                repo=self.repo,
                number=1,
                version=issue.version,
                assignees=["alice"],
            )
            check_rejected(
                lambda: self.call("SetAssignees", assignment, token),
                grpc.StatusCode.PERMISSION_DENIED,
            )
            saved = self.owner("GetItem", "ItemKey", repo=self.repo, number=1)
            require(
                saved.version == issue.version and not saved.assignees,
                "denied assignment changed issue",
            )
