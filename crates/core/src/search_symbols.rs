// [INPUT]: UTF-8 文本 blob、仓库 revision 和当前索引构建上下文
// [OUTPUT]: Rust、TypeScript/JavaScript、Python、Go、JVM、C/C++ 的行首声明、语言与原始行号
// [POS]: P3 符号搜索首个垂直切片。不替代语法树，不承担权限判断
// [PROTOCOL]: Update this header, then check AGENTS.md

use crate::store::{Ctx, R, Repository, params};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Symbol {
    pub(crate) line: i64,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) language: String,
}

// 对每个文件独立跟踪跨行注释及常见的多行字符串。只把行首代码送入声明识别。
#[derive(Default)]
struct LexState {
    closing: Option<&'static str>,
}

impl LexState {
    fn leading_code<'a>(&mut self, line: &'a str, language: &str) -> &'a str {
        let python = language == "python";
        let mut tail = line;
        let mut prefix = self.closing.map(|_| "");
        while !tail.is_empty() {
            if let Some(end) = self.closing {
                let Some((_, rest)) = tail.split_once(end) else {
                    return prefix.unwrap_or("");
                };
                self.closing = None;
                tail = rest;
                continue;
            }
            let Some(i) = tail.find(['/', '#', '"', '\'', '`']) else {
                break;
            };
            let token = &tail[i..];
            if (python && token.starts_with('#')) || (!python && token.starts_with("//")) {
                return prefix.unwrap_or(&line[..line.len() - token.len()]);
            }
            let end = match language {
                _ if !python && token.starts_with("/*") => Some(("/*", "*/")),
                "python" if token.starts_with("'''") => Some(("'''", "'''")),
                "python" | "java" | "kotlin" | "scala" if token.starts_with("\"\"\"") => {
                    Some(("\"\"\"", "\"\"\""))
                }
                "javascript" | "typescript" | "go" if token.starts_with('`') => Some(("`", "`")),
                "rust"
                    if line[..line.len() - token.len()].ends_with('r')
                        && token.starts_with("#\"") =>
                {
                    Some(("#\"", "\"#"))
                }
                _ => None,
            };
            if let Some((start, end)) = end {
                prefix.get_or_insert(&line[..line.len() - token.len()]);
                self.closing = Some(end);
                tail = &token[start.len()..];
                continue;
            }

            // 不把单行字符串里的 /* 等内容当作跨行注释。Rust 生命周期可以没有结束单引号。
            let quote = token.as_bytes()[0];
            tail = &token[1..];
            if quote == b'\'' && language == "rust" {
                // 跳过单个字符和简单转义，避免双引号字符开启跨行字符串。
                let value = tail.strip_prefix('\\').unwrap_or(tail);
                if let Some(ch) = value.chars().next()
                    && let Some(rest) = value[ch.len_utf8()..].strip_prefix('\'')
                {
                    tail = rest;
                }
                continue;
            }
            if quote == b'"' || quote == b'\'' {
                let mut escaped = false;
                let end = tail.bytes().position(|ch| {
                    let closed = !escaped && ch == quote;
                    escaped = !escaped && ch == b'\\';
                    closed
                });
                let Some(pos) = end else {
                    if language == "rust" {
                        self.closing = Some("\"");
                    }
                    break;
                };
                tail = &tail[pos + 1..];
            }
        }
        prefix.unwrap_or(line)
    }
}

fn identifier(value: &str) -> Option<&str> {
    let value = value.trim_start();
    let initial = value.chars().next()?;
    if !initial.is_alphabetic() && initial != '_' && initial != '$' {
        return None;
    }
    let name = value
        .split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
        .next()?;
    (name.len() <= 256).then_some(name)
}

fn after_modifiers<'a>(mut line: &'a str, modifiers: &[&str]) -> &'a str {
    while let Some((word, rest)) = line.split_once(char::is_whitespace) {
        if !modifiers.contains(&word) {
            break;
        }
        line = rest.trim_start();
    }
    line
}

// C、C++ 和 Java 的普通函数至少带一个返回类型。过滤控制流、赋值和调用表达式。
fn typed_function(line: &str) -> Option<&str> {
    let (head, args) = line.split_once('(')?;
    let (head, name) = head
        .trim_end()
        .rsplit_once(|c: char| c.is_whitespace() || matches!(c, '*' | '&'))?;
    let name = name.rsplit("::").next()?;
    let first = head.split_whitespace().next()?;
    if matches!(
        first,
        "return"
            | "throw"
            | "new"
            | "else"
            | "if"
            | "while"
            | "for"
            | "case"
            | "delete"
            | "switch"
            | "assert"
            | "yield"
    ) || !head
        .chars()
        .all(|c| c.is_alphanumeric() || c.is_whitespace() || "_:<>[],&*.".contains(c))
        || !args.contains(')')
        || identifier(name)? != name
    {
        return None;
    }
    Some(name)
}

fn declaration<'a>(line: &'a str, language: &str) -> Option<(&'a str, &'static str)> {
    let line = line.trim_start();
    let line = match language {
        "rust" => after_modifiers(
            line,
            &[
                "pub",
                "pub(crate)",
                "pub(super)",
                "pub(self)",
                "unsafe",
                "async",
                "extern",
                "\"C\"",
            ],
        ),
        "javascript" | "typescript" => {
            after_modifiers(line, &["export", "default", "declare", "async", "abstract"])
        }
        "python" => after_modifiers(line, &["async"]),
        "java" | "kotlin" | "scala" => after_modifiers(
            line,
            &[
                "public",
                "protected",
                "private",
                "final",
                "static",
                "abstract",
                "internal",
                "data",
                "suspend",
                "override",
                "sealed",
                "case",
                "open",
                "inline",
            ],
        ),
        _ => line,
    };
    let (keyword, rest) = line.split_once(char::is_whitespace)?;
    let mut rest = rest.trim_start();
    let kind = match (language, keyword) {
        ("rust", "fn") | ("kotlin", "fun") | ("python" | "scala", "def") => "function",
        ("rust", "const") if rest.starts_with("fn ") => {
            rest = &rest[3..];
            "function"
        }
        ("rust", "static") => {
            rest = after_modifiers(rest, &["mut"]);
            "static"
        }
        ("rust", "mod") => "module",
        ("rust", "impl") => "impl",
        ("rust", _) if line.starts_with("impl<") => {
            rest = line.split_once('>')?.1;
            "impl"
        }
        ("rust" | "scala", "trait") => "trait",
        ("rust", "struct") => "struct",
        ("c" | "cpp", "struct") if !rest.contains('(') => "struct",
        ("rust" | "javascript" | "typescript" | "go", "const") => "constant",
        ("rust" | "typescript" | "go" | "scala", "type") => "type",
        ("go", "func") => {
            if rest.starts_with('(') {
                rest = rest.split_once(')')?.1;
            }
            "function"
        }
        ("javascript" | "typescript", "function" | "function*") => {
            rest = rest.strip_prefix('*').unwrap_or(rest);
            "function"
        }
        ("typescript" | "javascript", "let")
        | ("typescript" | "javascript" | "go" | "kotlin" | "scala", "var") => "variable",
        ("kotlin" | "scala", "val") => "constant",
        ("kotlin" | "scala", "object") => "object",
        ("java", "record") => "record",
        ("typescript" | "java" | "kotlin", "interface") => "interface",
        ("cpp" | "typescript", "namespace") => "namespace",
        ("python" | "javascript" | "typescript" | "java" | "kotlin" | "scala" | "cpp", "class") => {
            "class"
        }
        ("rust" | "typescript" | "java" | "kotlin" | "scala" | "c" | "cpp", "enum") => {
            rest = after_modifiers(rest, &["class", "struct"]);
            "enum"
        }
        ("java" | "c" | "cpp", _) => return Some((typed_function(line)?, "function")),
        _ => return None,
    };
    Some((identifier(rest)?, kind))
}

pub(crate) fn language_for_path(path: &str) -> Option<&'static str> {
    let extension = path.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match extension.as_str() {
        "rs" => "rust",
        "ts" | "tsx" | "mts" | "cts" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" => "python",
        "go" => "go",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "scala" => "scala",
        "c" | "h" => "c",
        "cc" | "cp" | "cpp" | "cxx" | "hh" | "hpp" | "hxx" => "cpp",
        _ => return None,
    })
}

pub(crate) fn extract(path: &str, text: &str) -> Vec<Symbol> {
    let Some(language) = language_for_path(path) else {
        return Vec::new();
    };
    let mut state = LexState::default();
    text.lines()
        .enumerate()
        .filter_map(|(index, line)| {
            declaration(state.leading_code(line, language), language).map(|(name, kind)| Symbol {
                line: index as i64 + 1,
                name: name.to_owned(),
                kind: kind.to_owned(),
                language: language.to_owned(),
            })
        })
        .collect()
}

pub(crate) fn index_blob(
    c: &Ctx<'_>,
    repo: &Repository,
    revision: &str,
    previous: Option<&str>,
    path: &str,
    oid: &str,
    text: &str,
) -> R<()> {
    let Some(language) = language_for_path(path) else {
        return Ok(());
    };
    // 同一个 blob 可以出现在多个路径，改扩展名时要重新选择语言。
    if let Some(previous) = previous {
        let copied = c.db.execute(
            "INSERT INTO search_symbols(repo,revision,path,line,name,folded_name,kind,language,oid)
             SELECT repo,?3,?4,line,name,folded_name,kind,language,oid FROM search_symbols
             WHERE repo=?1 AND revision=?2 AND oid=?5 AND language=?6
               AND path=(SELECT MIN(path) FROM search_symbols
                         WHERE repo=?1 AND revision=?2 AND oid=?5 AND language=?6)",
            params![repo.id, previous, revision, path, oid, language],
        )?;
        if copied > 0 {
            return Ok(());
        }
    }
    for symbol in extract(path, text) {
        c.db.execute(
            "INSERT INTO search_symbols(repo,revision,path,line,name,folded_name,kind,language,oid)
             VALUES(?,?,?,?,?,?,?,?,?)",
            params![
                repo.id,
                revision,
                path,
                symbol.line,
                symbol.name,
                symbol.name.to_ascii_lowercase(),
                symbol.kind,
                symbol.language,
                oid
            ],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_supported_declarations() {
        let symbols = extract(
            "src/lib.rs",
            "pub fn run() {}\nstruct Config {}\nimpl Config {}\n",
        );
        assert_eq!(
            symbols.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["run", "Config", "Config"]
        );
        assert_eq!(symbols[0].kind, "function");
        let ts = extract(
            "src/app.ts",
            "export interface User {}\nconst answer = 42;\nfunction boot() {}\n",
        );
        assert_eq!(ts.len(), 3);
        assert_eq!(ts[1].name, "answer");
        let go = extract(
            "main.go",
            "func (s *Server) Serve() {}\ntype Server struct {}\n",
        );
        assert_eq!(go[0].name, "Serve");
        assert_eq!(go[1].name, "Server");
    }

    #[test]
    fn ignores_unknown_files() {
        assert!(extract("README.md", "class Nope {}\n").is_empty());
        assert!(extract("rs", "fn not_rust() {}").is_empty());
    }

    #[test]
    fn recognizes_single_line_declarations_and_modifiers() {
        for (path, source, name, kind) in [
            (
                "mod.rs",
                "pub(crate) async unsafe fn run<T>() {}",
                "run",
                "function",
            ),
            (
                "mod.rs",
                "pub const fn magic() -> i32 { 42 }",
                "magic",
                "function",
            ),
            ("mod.rs", "static mut COUNT: usize = 0;", "COUNT", "static"),
            ("mod.rs", "impl<T> Buffer<T> {}", "Buffer", "impl"),
            ("mod.rs", "pub struct Id(String);", "Id", "struct"),
            (
                "api.TSX",
                "export default async function load() {}",
                "load",
                "function",
            ),
            ("api.js", "export function* $ids() {}", "$ids", "function"),
            ("api.js", "const task = function() {};", "task", "constant"),
            ("job.py", "    async def 处理(self):", "处理", "function"),
            ("job.py", "class Runner(Base):", "Runner", "class"),
            (
                "main.go",
                "func (s *Server[T]) Serve() {}",
                "Serve",
                "function",
            ),
            ("Main.java", "public final class Main {}", "Main", "class"),
            (
                "Main.java",
                "public static void main(String[] args) {",
                "main",
                "function",
            ),
            (
                "Api.kt",
                "internal suspend fun request() = call()",
                "request",
                "function",
            ),
            ("Api.scala", "case class Event(id: Int)", "Event", "class"),
            (
                "Api.scala",
                "override def handle() = run()",
                "handle",
                "function",
            ),
            (
                "main.c",
                "static int sum(int a, int b) { return a+b; }",
                "sum",
                "function",
            ),
            ("api.h", "int *lookup(int id);", "lookup", "function"),
            ("api.hpp", "enum class State { On, Off };", "State", "enum"),
            (
                "api.cc",
                "void Service::start() const {",
                "start",
                "function",
            ),
        ] {
            let symbols = extract(path, source);
            assert_eq!(symbols.len(), 1, "{path}: {source}");
            assert_eq!(symbols[0].name, name, "{source}");
            assert_eq!(symbols[0].kind, kind, "{source}");
        }
    }

    #[test]
    fn skips_comments_strings_and_calls_without_losing_line_numbers() {
        for (path, source, at) in [
            (
                "a.rs",
                "// fn fake() {}\n/*\nfn fake() {}\n*/\nfn real() {}",
                5,
            ),
            ("a.rs", "let s = r#\"\nstruct Fake;\n\"#;\nfn real() {}", 4),
            ("a.rs", "let s = \"\nstruct Fake;\n\";\nfn real() {}", 4),
            ("a.rs", "/*\nfn fake() {} */\nfn real() {}", 3),
            ("a.rs", "let s = \"fn fake() {}\";\nfn real() {}", 2),
            ("a.rs", "let quote = '\"';\nfn real() {}", 2),
            ("a.rs", "let quote = '\\\"';\nfn real() {}", 2),
            ("a.rs", "let s: &'a str = \"/*\";\nfn real() {}", 2),
            (
                "a.js",
                "console.log('function fake() {}');\nfunction real() {}",
                2,
            ),
            (
                "a.ts",
                "/* comment */\n// class Fake {}\nfunction real() {}",
                3,
            ),
            (
                "a.py",
                "# class Fake:\n\"\"\"\ndef fake():\n\"\"\"\ndef real():",
                5,
            ),
            ("a.go", "s := `\nfunc fake() {}\n`\nfunc real() {}", 4),
            (
                "a.cpp",
                "if (ok) run();\nresult = fn();\nreturn result();\nint real() {",
                4,
            ),
            (
                "A.java",
                "call();\nnew Fake();\nobj.call();\npublic void real() {",
                4,
            ),
        ] {
            let symbols = extract(path, source);
            assert_eq!(symbols.len(), 1, "{path}: {symbols:?}");
            assert_eq!(symbols[0].name, "real");
            assert_eq!(symbols[0].line, at);
        }
    }

    #[test]
    fn rejects_invalid_and_oversized_names_instead_of_truncating() {
        let too_long = "中".repeat(86);
        let text = format!("fn {too_long}() {{}}\nfn 1invalid() {{}}\nfn valid() {{}}");
        let symbols = extract("a.rs", &text);
        assert_eq!(symbols.len(), 1);
        assert_eq!(symbols[0].name, "valid");
    }
}
