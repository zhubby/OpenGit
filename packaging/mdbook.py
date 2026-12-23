# [INPUT]: mdBook 章节树、相对源码链接和原文中的 Mermaid 流程图。
# [OUTPUT]: 转换书外链接、隐藏计划元数据并引用本地 SVG 的 HTML 渲染输入。
# [POS]: 仅处理构建内存中的章节，保留 GitHub 和离线包共用的 Markdown。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import hashlib
import json
import posixpath
import re
import sys
from pathlib import Path
from urllib.parse import unquote

DIAGRAMS = {
    "architecture.md": ("architecture", "Git 传输、权限检查与存储"),
    "plans/2026-12-15-001-feat-opengit-code-hosting-plan.md": (
        "implementation", "首版实施单元之间的依赖"
    ),
}


def chapters(items):
    for item in items:
        if "Chapter" in item:
            chapter = item["Chapter"]
            yield chapter
            yield from chapters(chapter["sub_items"])


def render(chapter, repository):
    path = chapter["path"]
    parent = posixpath.dirname(path)

    def source_link(match):
        target = posixpath.normpath(posixpath.join("docs", parent, match[1]))
        if target.startswith("docs/"):
            return match[0]
        if target.startswith("../") or not Path(unquote(target)).is_file():
            raise ValueError(f"{path}: 找不到源码文件 {target}")
        return f"]({repository}/blob/main/{target}"

    def diagram(match):
        name, alt = DIAGRAMS[path]
        svg = f"diagrams/{name}.svg"
        digest = hashlib.sha256(match[1].strip().encode()).hexdigest()
        if f"mermaid-sha256: {digest}" not in (Path("docs") / svg).read_text(encoding="utf-8"):
            raise ValueError(f"{path}: 请同步 {svg} 与 Mermaid 原图，核对后更新摘要 {digest}")
        url = posixpath.relpath(svg, parent or ".")
        return f"[![{alt}]({url})]({url})"

    content = re.sub(r"\A---\n.*?\n---\n", "", chapter["content"], flags=re.S)
    content = re.sub(r"\]\((\.\./[^#?\s)]+)", source_link, content)
    return re.sub(r"^```mermaid\n(.*?)^```$", diagram, content, flags=re.M | re.S)


if __name__ == "__main__":
    if sys.argv[1:2] == ["supports"]:
        sys.exit(0 if sys.argv[2] == "html" else 1)

    context, book = json.load(sys.stdin)
    repository = context["config"]["output"]["html"]["git-repository-url"]
    # mdBook 0.5 将顶层 sections 改名为 items。
    for chapter in chapters(book.get("items", book.get("sections"))):
        chapter["content"] = render(chapter, repository)
    json.dump(book, sys.stdout, ensure_ascii=False)
