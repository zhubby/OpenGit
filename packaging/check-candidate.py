#!/usr/bin/env python3
# [INPUT]: 完整 Git 历史、Cargo 清单、protoc、部署模板和可选的本地制品。
# [OUTPUT]: 版本、源码、协议、格式、四程序、镜像来源、离线包和 Docker 归档的可复核 JSON 清单。
# [POS]: 在源码根目录执行。冻结含测试邮件、账号邮箱、用户、组织、仓库与项目管理、资源文件存储、部署配置、系统运行参数和 Web 事件流限额查询的协议与格式 36，保留已发布迁移校验，独立于发布操作。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import tomllib

BASE = "3c393d899a50b675cfbbffce410706d03632a5e0"
# 在 cdbd659 上新增测试邮件、四项用户管理、四项仓库管理、五项组织与项目管理、三项系统配置、两项部署配置、三项存储 RPC、本地资源目录、远端资源计数和站点工号字段。摘要包含导入，不含源码位置。
CANDIDATE_DESCRIPTOR = "fff40e904ce234d6ac23ea9da81f1cc1289e6a374f0d1374b9321302a1915cae"
SITE_MIGRATION = [
    "site_integrations.sql",
    "bf5688159694af388dcdb2c3cb70e21b8e5b1f029401fadd68dd1c8cc97c065c",
]
PROGRAMS = ("opengit", "og", "git-remote-opengit", "opengit-import")
PROTOCOLS = ("opengit.proto", "opengit.protoset")


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def require(condition, why):
    if not condition:
        raise ValueError(why)


def sha(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


# 只纳入交付输入，排除根目录的解包输出和构建缓存。
INPUTS = (
    "Cargo.toml",
    "Cargo.lock",
    "src",
    "crates",
    "proto",
    "web",
    "deploy",
    "packaging",
    "tests",
    "docs",
    "README.md",
    ".github",
    "book.toml",
    "theme",
    "sdk",
    ".dockerignore",
    ".gitignore",
    "AGENTS.md",
)


def source_hash():
    paths = subprocess.check_output(
        [
            "git",
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            *INPUTS,
        ]
    ).split(b"\0")
    digest = hashlib.sha256()
    for name in sorted(filter(None, paths)):
        path = Path(name.decode())
        if path.is_file():
            digest.update(name + b"\0" + bytes.fromhex(sha(path)))
    return digest.hexdigest()


def versions():
    version = tomllib.loads(Path("Cargo.toml").read_text())["workspace"]["package"][
        "version"
    ]
    lock = tomllib.loads(Path("Cargo.lock").read_text())["package"]
    workspace = json.loads(
        run("cargo", "metadata", "--locked", "--no-deps", "--format-version", "1")
    )["packages"]
    for package in workspace:
        name = package["name"]
        require(
            package["version"] == version
            and [p["version"] for p in lock if p["name"] == name and "source" not in p]
            == [version],
            name,
        )
    for path, strings in {
        "deploy/compose.yaml": [
            "OPENGIT_IMAGE:-opengit:" + version + "}",
            "OPENGIT_WEB_IMAGE:-opengit-web:" + version + "}",
        ],
        "deploy/compose.import.yaml": [
            "OPENGIT_IMPORT_IMAGE:-opengit-import:" + version + "}"
        ],
        "deploy/helm/opengit/Chart.yaml": [f'appVersion: "{version}"'],
        "deploy/helm/opengit-web/Chart.yaml": [f'appVersion: "{version}"'],
        "deploy/helm/opengit-web/values.yaml": [
            f'tag: "{version}"',
            f"image: opengit-import:{version}\n",
        ],
        "web/components/terminal.tsx": [f"OpenGit {version}<"],
    }.items():
        contents = Path(path).read_text()
        for token in strings:
            require(token in contents, f"{path} 与 {version} 不一致")
    return version


def contract(root, output, schema):
    proto = root / "proto"
    run(
        "protoc",
        "-I",
        proto,
        "--include_imports",
        f"--descriptor_set_out={output}",
        proto / "opengit.proto",
    )
    core = root / "crates/core/src"
    source = (core / "migrations.rs").read_text()
    steps = source.split("const STEPS:", 1)[1].split("];", 1)[0]
    files = re.findall(r'include_str!\("([^"]+[.]sql)"\)', steps)
    require(
        len(files) == schema - 1
        and len(set(files)) == schema - 1
        and "const CURRENT: i64 = STEPS.len() as i64 + 1;" in source,
        f"格式应为 {schema}",
    )
    return {
        "rpc": len(
            re.findall(r"^\s*rpc\s+", (proto / "opengit.proto").read_text(), re.M)
        ),
        "descriptor": sha(output),
        "schema": len(files) + 1,
        "migrations": [
            [f, sha(core / f)] for f in ["schema.sql", "postgres.sql", *files]
        ],
    }


def compare(current, frozen):
    require(
        current["rpc"] == 264 and current["descriptor"] == CANDIDATE_DESCRIPTOR,
        f"协议已变更，RPC 数量 {current['rpc']}，描述符 SHA-256 {current['descriptor']}",
    )
    require(
        current["migrations"] == [*frozen["migrations"], SITE_MIGRATION],
        "迁移内容或顺序已变更",
    )


def image_metadata(info, arch, version, commit):
    labels = info["Config"]["Labels"] or {}
    require(info["Os"] == "linux" and info["Architecture"] == arch, "镜像平台不符")
    require(
        labels.get("org.opencontainers.image.version") == version
        and labels.get("org.opencontainers.image.revision") == commit,
        "镜像版本或提交不符",
    )
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", info.get("Id", "")), "镜像缺失摘要")
    require(labels.get("org.opencontainers.image.source"), "缺失镜像来源")
    return {
        "id": info["Id"],
        "repoDigests": info.get("RepoDigests") or [],
        "source": labels.get("org.opencontainers.image.source"),
    }


def check_archive(path, core, arch):
    with tarfile.open(path, "r:gz") as archive:
        (entry,) = json.load(archive.extractfile("manifest.json"))
        require(core["tag"] in entry["RepoTags"], "归档镜像标签不符")
        config = archive.extractfile(entry["Config"]).read()
        require(
            "sha256:" + hashlib.sha256(config).hexdigest() == core["id"],
            "归档与实测镜像不符",
        )
        info = json.loads(config)
        require(info["os"] == "linux" and info["architecture"] == arch, "归档平台不符")


def check_bundle(path, report):
    cpu = {"arm64": "aarch64", "amd64": "x86_64"}.get(report.get("arch"))
    require(cpu and "binaries" in report, "离线包需要对应 Linux 架构及程序")
    root = f"opengit-{report['version']}-{cpu}-unknown-linux-gnu"
    require(path.name == root + ".tar.gz", "离线包版本或架构不符")
    expected = {f"bin/{name}": report["binaries"][name] for name in PROGRAMS}
    for name in PROTOCOLS:
        matches = [
            digest
            for file, digest in report["artifacts"].items()
            if Path(file).name == name
        ]
        require(len(matches) == 1, f"离线包需要唯一的独立制品 {name}")
        expected[f"proto/{name}"] = matches[0]

    # 直接读取包内字节，防止另一轮构建的离线包连同其自身的 SHA256SUMS 通过检查。
    seen = set()
    with tarfile.open(path, "r|gz") as archive:
        for member in archive:
            entry = Path(member.name)
            require(
                entry.is_relative_to(root)
                and ".." not in entry.parts
                and (member.isfile() or member.isdir())
                and entry not in seen,
                f"离线包条目无效或重复 {entry}",
            )
            seen.add(entry)
            name = entry.relative_to(root).as_posix()
            if name not in expected:
                continue
            require(member.isfile(), f"离线包条目应为文件 {name}")
            if name.startswith("bin/"):
                require(member.mode & 0o111, f"离线包缺少可执行权限 {name}")
            with archive.extractfile(member) as handle:
                digest = hashlib.file_digest(handle, "sha256").hexdigest()
            require(digest == expected.pop(name), f"离线包与候选不符 {name}")
    require(not expected, f"离线包缺少 {', '.join(expected)}")


def check_bundle_cases(temp, version):
    root = f"opengit-{version}-aarch64-unknown-linux-gnu"
    path = temp / (root + ".tar.gz")

    def digests(names):
        return {name: hashlib.sha256(name.encode()).hexdigest() for name in names}

    report = dict(
        version=version,
        arch="arm64",
        binaries=digests(PROGRAMS),
        artifacts=digests(PROTOCOLS),
    )
    files = {f"bin/{name}": name.encode() for name in PROGRAMS}
    files.update({f"proto/{name}": name.encode() for name in PROTOCOLS})
    for fault, replacement in (
        ("", None),
        ("bin/og", b"stale"),
        ("proto/opengit.proto", b"stale"),
        ("proto/opengit.protoset", None),
    ):
        with tarfile.open(path, "w:gz") as archive:
            for name, contents in files.items():
                payload = replacement if name == fault else contents
                if payload is None:
                    continue
                entry = tarfile.TarInfo(f"{root}/{name}")
                entry.size, entry.mode = len(payload), 0o755
                archive.addfile(entry, io.BytesIO(payload))
        try:
            check_bundle(path, report)
        except ValueError as error:
            if not fault or fault not in str(error):
                raise
        else:
            require(not fault, f"错误离线包通过检查 {fault}")


def check_negative_cases(frozen, current, version):
    item = {
        "Os": "linux",
        "Architecture": "arm64",
        "Id": "sha256:" + "0" * 64,
        "Config": {
            "Labels": {
                "org.opencontainers.image.version": version,
                "org.opencontainers.image.revision": BASE,
                "org.opencontainers.image.source": "https://example.test/repository",
            }
        },
    }
    image_metadata(item, "arm64", version, BASE)
    for check in [
        lambda: image_metadata(item, "arm64", "1.14.11", BASE),
        lambda: image_metadata(item, "amd64", version, BASE),
        lambda: image_metadata(
            dict(
                item,
                Config={
                    "Labels": {
                        **item["Config"]["Labels"],
                        "org.opencontainers.image.source": "",
                    }
                },
            ),
            "arm64",
            version,
            BASE,
        ),
        lambda: image_metadata(dict(item, Id=""), "arm64", version, BASE),
        lambda: compare(dict(current, rpc=current["rpc"] - 1), frozen),
        lambda: compare(dict(current, descriptor="0" * 64), frozen),
        lambda: compare(
            dict(
                current,
                migrations=[["schema.sql", "0" * 64], *current["migrations"][1:]],
            ),
            frozen,
        ),
    ]:
        try:
            check()
        except ValueError:
            continue
        raise ValueError("错误候选通过检查")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--bin", type=Path)
    parser.add_argument("--web-build", type=Path)
    parser.add_argument("--arch")
    parser.add_argument("--image")
    parser.add_argument("--web-image")
    parser.add_argument("--import-image")
    parser.add_argument("--artifact", action="append", type=Path, default=[])
    parser.add_argument("--verify", type=Path)
    args = parser.parse_args()
    version = versions()
    commit = run("git", "rev-parse", "HEAD")
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        archive = subprocess.check_output(
            [
                "git",
                "archive",
                BASE,
                "proto",
                "crates/core/src/migrations.rs",
                "crates/core/src/*.sql",
            ]
        )
        subprocess.run(["tar", "-xf", "-", "-C", temp], input=archive, check=True)
        frozen = contract(temp, temp / "old.pb", 35)
        current = contract(Path("."), temp / "candidate.pb", 36)
        compare(current, frozen)
        if args.self_test:
            check_negative_cases(frozen, current, version)
            check_bundle_cases(temp, version)
    report = dict(
        version=version,
        commit=commit,
        dirty=bool(
            run("git", "status", "--porcelain", "--untracked-files=all", "--", *INPUTS)
        ),
        source=source_hash(),
        base=BASE,
        contract=current,
        tools={t: run(t, "--version") for t in ["cargo", "rustc", "protoc", "git"]},
    )
    if args.bin:
        require(args.arch, "需要目标架构")
        report.update(arch=args.arch, binaries={f: sha(args.bin / f) for f in PROGRAMS})
        if not args.image:
            require(
                run(args.bin.resolve() / "og", "--version") == f"og {version}",
                "og 版本不符",
            )
    if args.web_build:
        report["webBuildId"] = args.web_build.read_text().strip()
        require(report["webBuildId"], "缺失 Web 构建 ID")
    for role, tag in (
        ("core", args.image),
        ("web", args.web_image),
        ("importer", args.import_image),
    ):
        if tag:
            require(args.bin and args.arch, "镜像必须关联架构及程序")
            info = json.loads(run("docker", "image", "inspect", tag))[0]
            meta = image_metadata(info, args.arch, version, commit)
            if role != "core":
                require(
                    args.image and meta["source"] == report["core"]["source"],
                    "镜像来源不一致",
                )
            command = [
                "docker",
                "run",
                "--platform",
                f"linux/{args.arch}",
                "--rm",
                "--network",
                "none",
                "--entrypoint",
            ]
            if role in ("core", "importer"):
                if role == "core":
                    names = PROGRAMS
                    require(
                        run(*command, "og", meta["id"], "--version") == f"og {version}",
                        "镜像 og 版本不符",
                    )
                else:
                    names = ("git-remote-opengit", "opengit-import")
                result = run(
                    *command,
                    "sha256sum",
                    meta["id"],
                    *["/usr/local/bin/" + name for name in names],
                )
                require(
                    [line.split()[0] for line in result.splitlines()]
                    == [report["binaries"][name] for name in names],
                    "镜像与程序不符",
                )
            if role == "web":
                meta["buildId"] = run(
                    *command, "cat", meta["id"], "/app/.next/BUILD_ID"
                )
                require(meta["buildId"], "镜像构建 ID 缺失")
            report[role] = dict(meta, tag=tag)
    report["artifacts"] = {str(path): sha(path) for path in args.artifact}
    for path in args.artifact:
        if path.name.endswith(".docker.tar.gz"):
            require(args.image, "校验归档需要对应镜像")
            check_archive(path, report["core"], args.arch)
        elif path.name.endswith(".tar.gz"):
            check_bundle(path, report)
    if args.verify:
        require(json.loads(args.verify.read_text()) == report, "候选清单或制品发生变化")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
