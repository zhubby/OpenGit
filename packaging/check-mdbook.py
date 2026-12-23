# [INPUT]: docs 下的 Markdown 和已构建的 mdBook HTML 目录。
# [OUTPUT]: 缺失章节、无效站内链接、锚点和静态资源的定位信息。
# [POS]: 从仓库根目录运行的离线检查，不请求外部网站。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = set()
        self.links = []
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.add(attrs["id"])
        if tag != "base":
            for key in ("href", "src"):
                if attrs.get(key):
                    self.links.append((self.getpos()[0], attrs[key]))


def check(root):
    pages = {p: Page(p) for p in root.rglob("*.html")}
    errors = []
    chapters = {
        root / p.relative_to("docs").with_suffix(".html")
        for p in Path("docs").rglob("*.md")
        if p.name not in {"AGENTS.md", "SUMMARY.md"}
    }
    for path in sorted((chapters | {root / "index.html"}) - pages.keys()):
        errors.append(f"缺少 {path.name}，请核对 docs/SUMMARY.md 并重新构建")
    if not any(root.glob("searchindex*.js")):
        errors.append("缺少离线搜索索引")

    checked = 0
    for page, data in pages.items():
        for line, link in data.links:
            url = urlsplit(link)
            if url.scheme or url.netloc:
                continue
            target = (page.parent / unquote(url.path)).resolve() if url.path else page
            checked += 1
            if not target.is_relative_to(root) or not target.is_file():
                errors.append(f"{page.relative_to(root)}:{line} 缺少文件 {link}")
            elif target in pages and url.fragment and unquote(url.fragment) not in pages[target].ids:
                errors.append(f"{page.relative_to(root)}:{line} 缺少锚点 {link}")

    if errors:
        sys.exit("\n".join(errors))
    print(f"通过检查，共 {len(chapters)} 个章节，{checked} 处站内链接和资源引用。")


if __name__ == "__main__":
    check(Path(sys.argv[1] if len(sys.argv) > 1 else "target/mdbook").resolve())
