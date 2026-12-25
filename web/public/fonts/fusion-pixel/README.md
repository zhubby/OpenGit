# OpenGit 的 Fusion Pixel Web 字体

字体源自 [Fusion Pixel 2026.11.10](https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10)，使用 12px proportional / monospaced 的 zh-Hans 字形。字体及分片采用 OFL 1.1，版权和上游许可见本目录 `OFL.txt` 与 `LICENSES/`。

浏览器显示名称改为 `OpenGit Fusion UI` 和 `OpenGit Fusion Mono`，避免把本项目的 Unicode 分片与上游原文件混淆。字形、度量及原字库支持的全部码点保留，缺字仍由 CSS 的系统回退处理。

`manifest.json` 保存固定发行版本、下载地址、ZIP 和源字体 SHA256、源 cmap 摘要、分片大小及摘要。分片不依赖页面文案。Latin、GB2312 常用字符和其余 Unicode 分块共同覆盖完整源 cmap，实际按页面字符下载。

重新生成时先在隔离 Python 环境安装 `web/scripts/build-fonts-requirements.txt` 中的固定依赖，再运行以下命令。当前逐字节重复生成验证使用 Python 3.11.18、fonttools 4.51.0 与 Brotli 1.0.9。

```sh
python3 web/scripts/build-fonts.py --download
```

也可以下载清单中的两个原始 ZIP，并保留官方文件名，离线生成。

```sh
python3 web/scripts/build-fonts.py --archives /path/to/archives
python3 web/scripts/build-fonts.py --check
```

普通 `npm run build` 使用已提交资产，不联网下载字体，也不依赖 Python。

`web/app/fonts.css` 由生成器维护，使用 `font-display: swap`，不预加载。较宽的剩余块 face 排在前面，精确的 common/Latin face 排在后面，以便浏览器优先选择小分片。未包含的字形不会被 broad unicode-range 制造成虚假覆盖，字体 cmap 仍决定是否回退。

分片文件名包含 SHA-256 的前 12 位。`web/next.config.ts` 仅为这类 WOFF2 分片设置一年强缓存。更新字形时须重新生成分片和 CSS，避免沿用旧 URL。

分片缓存头、普通刷新复用、字体延迟、失败、实际选字和单/双格度量由 `web/tests/fonts.spec.ts` 验收。`web/tests/fonts-native-zoom.spec.ts` 通过一次性 Chromium 扩展验证 100%、125%、150% 和 200% 原生页面缩放。独立多引擎入口为 `web/playwright.fonts.config.ts`。

[PROTOCOL]: Update this header on change, then check AGENTS.md
