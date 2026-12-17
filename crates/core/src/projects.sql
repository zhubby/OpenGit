-- [INPUT]: OpenGit 项目、看板列、迭代和工作项关联
-- [OUTPUT]: 可分页的跨仓项目数据
-- [POS]: 由顺序迁移在同一事务内创建
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

CREATE TABLE projects(
    id TEXT PRIMARY KEY,
    seq BIGINT NOT NULL UNIQUE,
    owner TEXT NOT NULL REFERENCES principals(name),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    closed BOOLEAN NOT NULL DEFAULT FALSE,
    version BIGINT NOT NULL DEFAULT 1,
    created BIGINT NOT NULL,
    updated BIGINT NOT NULL,
    UNIQUE(owner,name)
);
CREATE TABLE project_columns(
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id BIGINT NOT NULL,
    name TEXT NOT NULL,
    position BIGINT NOT NULL,
    PRIMARY KEY(project,id),
    UNIQUE(project,name)
);
CREATE TABLE project_iterations(
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id BIGINT NOT NULL,
    name TEXT NOT NULL,
    starts BIGINT NOT NULL CHECK(starts >= 0),
    ends BIGINT NOT NULL CHECK(ends > starts),
    version BIGINT NOT NULL DEFAULT 1,
    PRIMARY KEY(project,id),
    UNIQUE(project,name)
);
CREATE TABLE project_items(
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id BIGINT NOT NULL,
    repo TEXT NOT NULL,
    number BIGINT NOT NULL,
    column_id BIGINT NOT NULL,
    iteration_id BIGINT,
    position BIGINT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(project,id),
    UNIQUE(project,repo,number),
    FOREIGN KEY(repo,number) REFERENCES items(repo,number) ON DELETE CASCADE,
    FOREIGN KEY(project,iteration_id) REFERENCES project_iterations(project,id),
    FOREIGN KEY(project,column_id) REFERENCES project_columns(project,id)
);
CREATE INDEX projects_owner ON projects(owner,closed,seq);
CREATE INDEX project_columns_order ON project_columns(project,position,id);
CREATE INDEX project_items_order ON project_items(project,column_id,position,id);
CREATE INDEX project_items_board ON project_items(project,position,id);
CREATE INDEX project_items_iteration ON project_items(project,iteration_id,position,id);
