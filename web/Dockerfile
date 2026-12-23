# [INPUT]: web/ Next.js application, lockfile, repository proto files and checked mdBook output.
# [OUTPUT]: Non-root production image for the OpenGit Web BFF.
# [POS]: Independent Web workload. OpenGit remains a separate gRPC service.
# [PROTOCOL]: Update this header, then check AGENTS.md

FROM node:22-alpine AS dependencies
WORKDIR /workspace/web
COPY web/package.json web/package-lock.json ./
RUN npm ci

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
