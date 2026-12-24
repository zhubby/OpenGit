-- [INPUT]: 账号、仓库和当前格式 22 数据。
-- [OUTPUT]: 公开个人资料和置顶仓库偏好。
-- [POS]: P2-0 个人资料迁移，SQLite 与 PostgreSQL 共用。
-- [PROTOCOL]: Update this header, then check AGENTS.md

CREATE TABLE user_profiles(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    bio TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    status_expires INTEGER NOT NULL DEFAULT 0,
    website TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE pinned_repositories(
    login TEXT NOT NULL REFERENCES principals(name) ON DELETE CASCADE,
    repo TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 5),
    PRIMARY KEY(login, repo),
    UNIQUE(login, position)
);
CREATE INDEX pinned_repositories_login ON pinned_repositories(login, position);

CREATE TABLE home_layout_preferences(
    login TEXT PRIMARY KEY REFERENCES principals(name) ON DELETE CASCADE,
    version INTEGER NOT NULL DEFAULT 1,
    block_order TEXT NOT NULL DEFAULT 'welcome,pending,recent-repositories,my-work,open-merge-requests,activity,stats',
    updated INTEGER NOT NULL DEFAULT 0
);
