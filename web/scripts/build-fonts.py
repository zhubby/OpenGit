#!/usr/bin/env python3
# [INPUT]: 固定 Fusion Pixel 2026.11.10 发布归档、SHA256 与固定字体生成依赖。
# [OUTPUT]: 保留全部源 cmap 的 Unicode 分片、OFL、可核验清单与异步 font-face。
# [POS]: 仅显式执行的字体资产构建工具，常规 Web 构建不下载字体。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
"""Run with pinned requirements, then --archives /path/to/cache or --download.

--check validates committed artifacts offline. --archives requires the two official
ZIP filenames. Generated font names are changed to OpenGit Fusion UI/Mono while
copyright and licensing name records and every license file remain included.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import tempfile
import urllib.request
import zipfile
from importlib.metadata import version
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "public/fonts/fusion-pixel"
CSS = ROOT / "app/fonts.css"
RELEASE = "2026.11.10"
BASE = f"https://github.com/TakWolf/fusion-pixel-font/releases/download/{RELEASE}"
SOURCES = {
    "ui": {
        "mode": "proportional",
        "archiveSha256": "4a0bab32ebb6ca0525f87024f3adbacf409a74b0fc8373d5345c93b1b7cbb075",
        "fontSha256": "4f0ccc75b874c97b79d0cbfa5babcd51d1fdc7da5be4ddc7f2895ccae3bc301d",
        "family": "OpenGit Fusion UI",
    },
    "mono": {
        "mode": "monospaced",
        "archiveSha256": "a7ac098e3515a8e0766a2e740000b9a10711252ca64c8e300983a3fbbaebd471",
        "fontSha256": "0e49529cca455fb1a2c3d7095a3e4f0478a9d43a52591d7d43c91658ae3ae5fd",
        "family": "OpenGit Fusion Mono",
    },
}
VERSIONS = {"fonttools": "4.51.0", "Brotli": "1.0.9"}
HEADER = """/*
 * [INPUT]: 固定 Fusion Pixel 2026.11.10 的全部源字符与可重复 Unicode 分片。
 * [OUTPUT]: 浏览器按字符后台下载的 UI/Mono 字体，失败时保留系统回退。
 * [POS]: 由 scripts/build-fonts.py 生成，禁止手工修改字体 URL 或范围。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"""


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def unicode_ranges(codepoints: set[int]) -> str:
    groups: list[tuple[int, int]] = []
    for point in sorted(codepoints):
        if groups and point == groups[-1][1] + 1:
            groups[-1] = (groups[-1][0], point)
        else:
            groups.append((point, point))
    return ",".join(f"U+{lo:X}" if lo == hi else f"U+{lo:X}-{hi:X}" for lo, hi in groups)


def common_cjk() -> set[int]:
    # GB2312 is fixed and independent of product copy. Rare user characters stay
    # in the complete remainder shards instead of being removed from the font.
    points: set[int] = set()
    for lead in range(0xA1, 0xF8):
        for trail in range(0xA1, 0xFF):
            try:
                points.update(map(ord, bytes((lead, trail)).decode("gb2312")))
            except UnicodeDecodeError:
                pass
    return points


def partitions(points: set[int]) -> list[tuple[str, set[int]]]:
    latin = {point for point in points if point <= 0x4FF}
    common = (common_cjk() & points) - latin
    rest = points - latin - common
    chunks = []
    for start in sorted({point // 8192 * 8192 for point in rest}):
        chunks.append((f"u{start:05x}", {point for point in rest if start <= point < start + 8192}))
    chunks.extend([("common", common), ("latin", latin)])
    return [(label, values) for label, values in chunks if values]


def check() -> None:
    from fontTools.ttLib import TTFont

    manifest = json.loads((OUTPUT / "manifest.json").read_text())
    assert manifest["release"] == RELEASE
    assert sha(CSS.read_bytes()) == manifest["cssSha256"], "Generated CSS changed"
    paths: set[str] = set()
    for source in manifest["fonts"]:
        all_points: set[int] = set()
        for shard in source["shards"]:
            data = (OUTPUT / shard["file"]).read_bytes()
            assert sha(data) == shard["sha256"], shard["file"]
            with TTFont(io.BytesIO(data)) as font:
                points = set(font.getBestCmap())
            assert not all_points & points, f"Overlapping cmap in {shard['file']}"
            all_points |= points
            assert unicode_ranges(points) == shard["unicodeRange"]
            paths.add(shard["file"])
        digest = sha(",".join(map(str, sorted(all_points))).encode())
        assert len(all_points) == source["characters"]
        assert digest == source["cmapSha256"], "Incomplete Unicode coverage"
    assert {path.name for path in OUTPUT.glob("*.woff2")} == paths
    for license_file, digest in manifest["licenses"].items():
        assert sha((OUTPUT / license_file).read_bytes()) == digest
    print(f"Verified {len(paths)} WOFF2 shards with complete source cmap coverage")


def build(directory: Path, download: bool) -> None:
    from fontTools import subset
    from fontTools.ttLib import TTFont

    for package, required in VERSIONS.items():
        assert version(package) == required, f"Install build-fonts-requirements.txt ({package}=={required})"
    OUTPUT.mkdir(parents=True, exist_ok=True)
    css = [HEADER]
    manifest: dict = {
        "release": RELEASE,
        "upstream": "https://github.com/TakWolf/fusion-pixel-font",
        "tools": VERSIONS,
        "strategy": "Latin up to U+04FF, fixed GB2312 common, remaining 8192-codepoint blocks; common and Latin faces last override broad blocks; no UI-copy-only subset",
        "fonts": [],
        "licenses": {},
    }
    generated: set[str] = set()
    for token, source in SOURCES.items():
        mode = source["mode"]
        archive_name = f"fusion-pixel-font-12px-{mode}-otf.woff2-v{RELEASE}.zip"
        archive_path = directory / archive_name
        url = f"{BASE}/{archive_name}"
        if download and not archive_path.exists():
            directory.mkdir(parents=True, exist_ok=True)
            request = urllib.request.Request(url, headers={"User-Agent": "OpenGit-font-build"})
            with urllib.request.urlopen(request, timeout=120) as response:
                archive_path.write_bytes(response.read())
        archive_data = archive_path.read_bytes()
        assert sha(archive_data) == source["archiveSha256"], "Source archive digest mismatch"
        archive = zipfile.ZipFile(io.BytesIO(archive_data))
        for name in archive.namelist():
            if name == "OFL.txt" or name.startswith("LICENSES/"):
                target = OUTPUT / name
                target.parent.mkdir(parents=True, exist_ok=True)
                data = archive.read(name)
                if name in manifest["licenses"]:
                    assert manifest["licenses"][name] == sha(data)
                target.write_bytes(data)
                manifest["licenses"][name] = sha(data)
        original_name = f"fusion-pixel-12px-{mode}-zh_hans.otf.woff2"
        font_data = archive.read(original_name)
        assert sha(font_data) == source["fontSha256"], "Source font digest mismatch"
        with TTFont(io.BytesIO(font_data)) as original:
            points = set(original.getBestCmap())
        font_record = {
            "family": source["family"], "mode": mode, "region": "zh-Hans",
            "sourceUrl": url, "archiveSha256": source["archiveSha256"],
            "sourceFile": original_name, "sourceSha256": sha(font_data), "sourceBytes": len(font_data),
            "characters": len(points), "cmapSha256": sha(",".join(map(str, sorted(points))).encode()),
            "shards": [],
        }
        for label, values in partitions(points):
            font = TTFont(io.BytesIO(font_data), recalcTimestamp=False)
            options = subset.Options()
            options.flavor = "woff2"
            options.name_IDs = ["*"]
            options.name_legacy = True
            options.name_languages = ["*"]
            options.harfbuzz_repacker = False
            worker = subset.Subsetter(options=options)
            worker.populate(unicodes=sorted(values))
            worker.subset(font)
            for record in font["name"].names:
                if record.nameID in (1, 2, 3, 4, 6, 16, 17):
                    name = "Regular" if record.nameID in (2, 17) else source["family"]
                    if record.nameID == 6:
                        name = name.replace(" ", "")
                    record.string = name.encode(record.getEncoding(), errors="replace")
            font.flavor = "woff2"
            output = io.BytesIO()
            font.save(output)
            data = output.getvalue()
            digest = sha(data)
            filename = f"fusion-{token}-{label}-{digest[:12]}.woff2"
            (OUTPUT / filename).write_bytes(data)
            generated.add(filename)
            ranges = unicode_ranges(values)
            css_ranges = ranges
            if label.startswith("u"):
                lo = int(label[1:], 16)
                css_ranges = f"U+{lo:X}-{lo + 8191:X}"
            font_record["shards"].append({
                "file": filename, "bytes": len(data), "sha256": digest,
                "characters": len(values), "unicodeRange": ranges, "cssUnicodeRange": css_ranges,
            })
            css.append(f'''@font-face {{
  font-family: "{source['family']}";
  src: url("/fonts/fusion-pixel/{filename}") format("woff2");
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  unicode-range: {css_ranges};
}}
''')
        manifest["fonts"].append(font_record)
    for old in OUTPUT.glob("*.woff2"):
        if old.name not in generated:
            old.unlink()
    CSS.write_text("\n".join(css))
    manifest["cssSha256"] = sha(CSS.read_bytes())
    (OUTPUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    check()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives", type=Path, help="Directory containing pinned official ZIPs")
    parser.add_argument("--download", action="store_true", help="Explicitly download missing pinned archives")
    parser.add_argument("--check", action="store_true", help="Offline integrity and complete-cmap check")
    args = parser.parse_args()
    if args.check:
        check()
    elif args.archives:
        build(args.archives, args.download)
    elif args.download:
        with tempfile.TemporaryDirectory(prefix="opengit-font-sources-") as directory:
            build(Path(directory), True)
    else:
        parser.error("Use --check, --archives DIRECTORY, or explicit --download")


if __name__ == "__main__":
    main()
