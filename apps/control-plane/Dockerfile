FROM node:22-bookworm-slim
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/control-plane ./apps/control-plane
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @alibi/domain build \
 && pnpm --filter @alibi/control-plane build
WORKDIR /repo/apps/control-plane
ENV ALIBI_CP_HOST=0.0.0.0
ENV ALIBI_CP_PORT=4100
EXPOSE 4100
CMD ["node", "dist/server.js"]
