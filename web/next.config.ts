/**
 * [INPUT]: 构建环境、国际化入口和字体生成器的分片命名规则。
 * [OUTPUT]: 独立部署产物、开发构建目录及带内容摘要的字体缓存头。
 * [POS]: OpenGit Web 的 Next.js 配置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false,
  serverExternalPackages: ["@grpc/grpc-js", "@grpc/proto-loader"],
  output: "standalone",
  outputFileTracingRoot: __dirname,
  outputFileTracingIncludes: {
    "/*": ["../proto/**/*.proto", "./messages/**/*.json"],
  },
  async headers() {
    // scripts/build-fonts.py 将 SHA-256 前 12 位写入分片名，内容更新时 URL 随之变化。
    return [{
      source: "/fonts/fusion-pixel/fusion-:family(ui|mono)-:shard(latin|common|u[0-9a-f]{5})-:hash([0-9a-f]{12}).woff2",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    }];
  },
  // 本地预览在生产构建期间仍会读取自身的路由和模块清单。
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",
};

export default createNextIntlPlugin("./i18n/request.ts")(nextConfig);
