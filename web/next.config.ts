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
  // 本地预览在生产构建期间仍会读取自身的路由和模块清单。
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",
};

export default createNextIntlPlugin("./i18n/request.ts")(nextConfig);
