# Control plane image. Runtime lives under /app so a compose bind-mount of
# the repo at /repo (for isolation mode 4 sandbox compose) cannot shadow dist/.
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/control-plane ./apps/control-plane
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @alibi/domain build \
 && pnpm --filter @alibi/control-plane build \
 && pnpm --filter @alibi/control-plane deploy --prod /app

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app /app
# Repo tree mount point for ALIBI_SANDBOX_COMPOSE_FILE (compose bind-mounts here).
RUN mkdir -p /repo
ENV ALIBI_CP_HOST=0.0.0.0
ENV ALIBI_CP_PORT=4100
EXPOSE 4100
CMD ["node", "dist/server.js"]
