# [INPUT]: Next.js 源码和锁文件、仓库协议与已校验的 mdBook 手册。
# [OUTPUT]: 验证原生 CSS 依赖可加载的非特权 Web 生产镜像。
# [POS]: Web BFF 独立构建，OpenGit 核心通过 gRPC 提供服务。
# [PROTOCOL]: Update this header, then check AGENTS.md

FROM node:22-alpine AS dependencies
WORKDIR /workspace/web
COPY web/package.json web/package-lock.json ./
# npm 可能跳过下载失败的可选原生模块。安装与加载检查必须一起通过才缓存此层。
RUN install_web_dependencies() { \
      npm ci --include=optional --prefer-offline && \
      node -e "require('lightningcss'); require('@tailwindcss/oxide')"; \
    }; \
    install_web_dependencies || install_web_dependencies

FROM node:22-alpine AS builder
WORKDIR /workspace
COPY --from=dependencies /workspace/web/node_modules ./web/node_modules
COPY web ./web
COPY proto ./proto
WORKDIR /workspace/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    OPENGIT_HANDBOOK_DIR=/app/handbook \
    OPENGIT_PROTO_FILE=/app/proto/opengit.proto
RUN addgroup -S -g 1001 opengit-web \
  && adduser -S -u 1001 -G opengit-web -h /app -H opengit-web \
  && mkdir -p /var/lib/opengit-web \
  && chown 1001:1001 /var/lib/opengit-web
COPY --from=builder --chown=1001:1001 /workspace/web/.next/standalone ./
COPY --from=builder --chown=1001:1001 /workspace/web/.next/static ./.next/static
COPY --from=builder --chown=1001:1001 /workspace/web/public ./public
COPY --from=builder --chown=1001:1001 /workspace/proto ./proto
COPY target/mdbook ./handbook
USER 1001:1001
EXPOSE 3000
VOLUME ["/var/lib/opengit-web"]
CMD ["node", "server.js"]
