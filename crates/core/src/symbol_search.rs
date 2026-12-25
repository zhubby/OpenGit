// [INPUT]: 已认证读会话、名称和语言筛选、仓库版本与分页游标
// [OUTPUT]: 指向可达提交原行的符号声明、续页游标和索引及扫描状态
// [POS]: 复用代码搜索的仓库范围和 Git 快照，授权后校验已读声明顺序，允许跨索引构建续页
// [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{Bare, MAX_BLOB, MAX_SCAN, valid_path, visible_scope};
use crate::{git, path_rules, search_symbols, store::*};
use ring::hmac;
use std::fmt::Write;

const BATCH: usize = 256;
const SIGNATURE_BYTES: usize = 512;

struct Source {
    repo: Repository,
    commit: String,
    rules: Vec<PathRule>,
    // None 表示需要直接读 Git，Some 表示已完成的符号索引及其覆盖状态。
    indexed: Option<bool>,
}

fn sources(c: &Ctx, q: &SearchSymbolsRequest) -> R<(Vec<Source>, String)> {
    let visible = visible_scope(c, &q.repos)?;
    let single = visible.len() == 1;
    let mut scope = Sha256::new();
    scope.update(encode(&(
        &c.user,
        &q.query,
        &q.name,
        &q.kind,
        &q.language,
        &q.path,
        &q.revision,
    ))?);
    let mut sources = Vec::new();
    for repo in visible {
        c.protect(&repo.id)?;
        let dir = git::path(c, &repo);
        let commit = match git::resolve(&dir, &q.revision) {
            Ok(commit) => commit,
            Err(e)
                if e.downcast_ref::<Status>()
                    .is_some_and(|s| s.code() == tonic::Code::NotFound)
                    && (!single || q.revision.is_empty() || q.revision == "HEAD") =>
            {
                scope.update(encode(&(&repo.id, "missing"))?);
                continue;
            }
            Err(e) => return Err(e),
        };
        let rules = path_rules::all_applicable(c, &repo, "read")?;
        let default = format!("refs/heads/{}", repo.branch);
        let indexed = if git::current_oid(&dir, &default)? == commit {
            c.db.query_row(
                "SELECT symbols_partial FROM search_index_revisions
                 WHERE repo=? AND revision=? AND state='ready' AND symbols_ready",
                params![repo.id, commit],
                |row| row.get::<_, bool>(0),
            )
            .optional()?
        } else {
            None
        };
        scope.update(encode(&(&repo.id, &commit, &rules))?);
        sources.push(Source {
            repo,
            commit,
            rules,
            indexed,
        });
    }
    Ok((sources, hex::encode(scope.finalize())))
}

fn cursor(key: &hmac::Key, fingerprint: &str, offset: usize, prefix: &Sha256) -> String {
    let digest = hex::encode(prefix.clone().finalize());
    let body = format!("s1.{fingerprint}.{offset}.{digest}.{}", now() + 900);
    let tag = hmac::sign(key, body.as_bytes());
    format!("{body}.{}", hex::encode(tag.as_ref()))
}

fn resume<'a>(key: &hmac::Key, fingerprint: &str, value: &'a str) -> R<(usize, &'a str)> {
    if value.is_empty() {
        return Ok((0, ""));
    }
    let invalid = || bad("invalid symbol cursor");
    let (body, tag) = value.rsplit_once('.').ok_or_else(invalid)?;
    hmac::verify(
        key,
        body.as_bytes(),
        &hex::decode(tag).map_err(|_| invalid())?,
    )
    .map_err(|_| invalid())?;
    let mut parts = body.split('.');
    ensure!(parts.next() == Some("s1"), invalid());
    ensure!(parts.next() == Some(fingerprint), stale());
    let skip = parts
        .next()
        .ok_or_else(invalid)?
        .parse()
        .map_err(|_| invalid())?;
    let digest = parts.next().ok_or_else(invalid)?;
    let expiry = parts
        .next()
        .ok_or_else(invalid)?
        .parse::<i64>()
        .map_err(|_| invalid())?;
    ensure!(parts.next().is_none(), invalid());
    ensure!(expiry > now(), stale());
    Ok((skip, digest))
}

fn url_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            out.push(byte as char);
        } else {
            write!(out, "%{byte:02X}").expect("writing to String");
        }
    }
    out
}

struct PageBuilder<'a> {
    query: &'a SearchSymbolsRequest,
    result: SearchSymbolsResults,
    skip: usize,
    expected_prefix: &'a str,
    prefix: Sha256,
    max: usize,
    entries: usize,
    bytes: usize,
}

impl PageBuilder<'_> {
    // 同一提交可从 Git 切换到索引。仅当已读声明的顺序和内容标识一致时才续读。
    fn push(&mut self, source: &Source, mut hit: SearchSymbol) -> R<bool> {
        if self.result.symbols.len() >= self.max {
            self.result.truncated = true;
            return Ok(false);
        }
        self.prefix
            .update(encode(&(&source.repo.id, &hit.path, hit.line, &hit.oid))?);
        if self.skip > 0 {
            self.skip -= 1;
            if self.skip == 0 {
                ensure!(
                    hex::encode(self.prefix.clone().finalize()) == self.expected_prefix,
                    stale()
                );
            }
            return Ok(true);
        }
        hit.repo = format!("{}/{}", source.repo.owner, source.repo.name);
        hit.url = format!(
            "/repos/{}/tree/{}?ref={}#L{}",
            hit.repo,
            url_path(&hit.path),
            source.commit,
            hit.line
        );
        hit.signature
            .truncate(hit.signature.floor_char_boundary(SIGNATURE_BYTES));
        self.result.symbols.push(hit);
        Ok(true)
    }

    fn indexed(&mut self, c: &Ctx, source: &Source) -> R<bool> {
        let q = self.query;
        let contains =
            c.db.dialect("instr(s.folded_name,?3)", "strpos(s.folded_name,?3)");
        let path = c.db.dialect("s.path", "s.path COLLATE \"C\"");
        let exact = if q.name.is_empty() {
            "?4=''"
        } else {
            "s.folded_name=?4"
        };
        let sql = format!(
            "SELECT s.path,s.line,s.name,s.kind,s.language,s.oid,substr(d.content,1,512)
             FROM search_symbols s
             JOIN search_documents d ON d.repo=s.repo AND d.revision=s.revision AND d.kind='code'
                 AND d.path=s.path AND d.number=s.line AND d.oid=s.oid
             WHERE s.repo=?1 AND s.revision=?2 AND {contains}>0 AND {exact}
               AND (?5='' OR s.kind=?5) AND (?6='' OR s.language=?6)
               AND (?7='' OR s.path=?7 OR substr(s.path,1,length(?7)+1)=?7||'/')
               AND ({path},s.line)>(?8,?9)
             ORDER BY {path},s.line LIMIT {BATCH}"
        );
        let mut after = (String::new(), 0i64);
        loop {
            let rows = c.db.rows(
                &sql,
                params![
                    source.repo.id,
                    source.commit,
                    q.query,
                    q.name,
                    q.kind,
                    q.language,
                    q.path,
                    after.0,
                    after.1
                ],
                |r| {
                    Ok(SearchSymbol {
                        path: r.get(0)?,
                        line: r.get(1)?,
                        name: r.get(2)?,
                        kind: r.get(3)?,
                        language: r.get(4)?,
                        oid: r.get(5)?,
                        signature: r.get(6)?,
                        ..Default::default()
                    })
                },
            )?;
            let last = rows.len() < BATCH;
            if let Some(row) = rows.last() {
                after = (row.path.clone(), row.line);
            }
            for hit in rows {
                if path_rules::check_applicable(&source.rules, &hit.path).is_ok()
                    && !self.push(source, hit)?
                {
                    return Ok(false);
                }
            }
            if last {
                return Ok(true);
            }
        }
    }

    fn scan(&mut self, c: &Ctx, source: &Source) -> R<bool> {
        if self.entries == 0 || self.bytes == 0 {
            self.result.partial = true;
            return Ok(true);
        }
        let bare = Bare::open_bare(git::path(c, &source.repo))?;
        let snapshot = c.app.ok_or_else(denied)?.search_index.snapshot(
            &source.repo.id,
            &bare,
            source.commit.parse()?,
        )?;
        self.result.partial |= snapshot.incomplete || snapshot.visited > self.entries;
        let mut files: Vec<_> = snapshot.files.iter().take(self.entries).collect();
        self.entries = self.entries.saturating_sub(snapshot.visited);
        files.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let odb = bare.odb()?;
        let q = self.query;
        for (path, id) in files {
            let Some(language) = search_symbols::language_for_path(path) else {
                continue;
            };
            if (!q.language.is_empty() && q.language != language)
                || !Path::new(path).starts_with(&q.path)
                || path_rules::check_applicable(&source.rules, path).is_err()
            {
                continue;
            }
            let size = odb.read_header(*id)?.0;
            if size > MAX_BLOB || size > self.bytes {
                self.result.partial = true;
                continue;
            }
            self.bytes -= size;
            let blob = bare.find_blob(*id)?;
            if blob.is_binary() || blob.content().contains(&0) {
                self.result.partial = true;
                continue;
            }
            let Ok(text) = std::str::from_utf8(blob.content()) else {
                self.result.partial = true;
                continue;
            };
            let mut lines = text.lines().enumerate();
            for symbol in search_symbols::extract(path, text) {
                if (!q.kind.is_empty() && symbol.kind != q.kind)
                    || (!q.name.is_empty() && !symbol.name.eq_ignore_ascii_case(&q.name))
                    || !symbol.name.to_ascii_lowercase().contains(&q.query)
                {
                    continue;
                }
                let Some((_, line)) = lines.find(|(i, _)| *i as i64 + 1 == symbol.line) else {
                    continue;
                };
                if !self.push(
                    source,
                    SearchSymbol {
                        path: path.clone(),
                        line: symbol.line,
                        name: symbol.name,
                        kind: symbol.kind,
                        language: symbol.language,
                        oid: id.to_string(),
                        signature: line[..line.floor_char_boundary(SIGNATURE_BYTES)].to_owned(),
                        ..Default::default()
                    },
                )? {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }
}

pub(crate) fn search_symbols(c: &Ctx, mut q: SearchSymbolsRequest) -> R<SearchSymbolsResults> {
    c.require("code:read")?;
    ensure!(
        q.repos.len() <= 200
            && q.repos.iter().all(|key| !key.contains(['\0', '\n', '\r']))
            && q.cursor.len() <= 4096
            && !q.revision.starts_with("refs/notes/"),
        bad("repository, revision or cursor")
    );
    ensure!(
        (!q.query.trim().is_empty() || !q.name.trim().is_empty())
            && q.query.len() <= 512
            && q.name.len() <= 512
            && q.kind.len() <= 128
            && q.language.len() <= 128,
        bad("symbol query")
    );
    for field in [&mut q.query, &mut q.name, &mut q.kind, &mut q.language] {
        ensure!(!field.contains(['\0', '\n', '\r']), bad("symbol filter"));
        field.make_ascii_lowercase();
    }
    git::validate_revision(&q.revision)?;
    valid_path(&q.path)?;
    let (sources, fingerprint) = sources(c, &q)?;
    let key = &c.app.ok_or_else(denied)?.symbol_cursor_key;
    let (skip, expected_prefix) = resume(key, &fingerprint, &q.cursor)?;
    let mut page = PageBuilder {
        query: &q,
        max: limit(q.limit) as usize,
        skip,
        expected_prefix,
        prefix: Sha256::new(),
        entries: 100_000,
        bytes: MAX_SCAN,
        result: SearchSymbolsResults {
            index_lag: sources.iter().any(|s| s.indexed.is_none()),
            partial: sources.iter().any(|s| s.indexed == Some(true)),
            ..Default::default()
        },
    };
    for source in &sources {
        let more = if source.indexed.is_some() {
            page.indexed(c, source)?
        } else {
            page.scan(c, source)?
        };
        if !more {
            break;
        }
    }
    ensure!(page.skip == 0, stale());
    if page.result.truncated {
        page.result.next_cursor = cursor(
            key,
            &fingerprint,
            skip + page.result.symbols.len(),
            &page.prefix,
        );
    }
    Ok(page.result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_authenticates_position_and_query() {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[1; 32]);
        let prefix = Sha256::new();
        let value = cursor(&key, "scope", 17, &prefix);
        let (position, digest) = resume(&key, "scope", &value).unwrap();
        assert_eq!(position, 17);
        assert_eq!(digest, hex::encode(prefix.finalize()));
        assert!(resume(&key, "other", &value).is_err());
        assert!(resume(&key, "scope", &value.replace(".17.", ".18.")).is_err());
    }

    #[test]
    fn url_escapes_reserved_path_bytes() {
        assert_eq!(url_path("src/a #?%中.rs"), "src/a%20%23%3F%25%E4%B8%AD.rs");
    }
}
