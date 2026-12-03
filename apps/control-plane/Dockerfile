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
# Mode 2/6 need psql; mode 4 needs Docker CLI + Compose; mode 5 needs kubectl.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl postgresql-client \
 && curl -fsSL https://download.docker.com/linux/static/stable/x86_64/docker-27.5.1.tgz \
    | tar -xz -C /tmp \
 && mv /tmp/docker/docker /usr/local/bin/docker \
 && mkdir -p /usr/local/lib/docker/cli-plugins \
 && curl -fsSL https://github.com/docker/compose/releases/download/v2.32.4/docker-compose-linux-x86_64 \
    -o /usr/local/lib/docker/cli-plugins/docker-compose \
 && chmod +x /usr/local/lib/docker/cli-plugins/docker-compose \
 && curl -fsSL -o /usr/local/bin/kubectl \
      "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl" \
 && chmod +x /usr/local/bin/kubectl \
 && rm -rf /tmp/docker /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app /app
# Repo tree mount point for sandbox compose + k8s manifests.
RUN mkdir -p /repo
ENV ALIBI_CP_HOST=0.0.0.0
ENV ALIBI_CP_PORT=4100
ENV ALIBI_SANDBOX_COMPOSE_FILE=/repo/docker-compose.sandbox.yml
ENV ALIBI_K8S_MANIFEST_DIR=/repo/k8s/sandbox
EXPOSE 4100
CMD ["node", "dist/server.js"]
