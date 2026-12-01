FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/demo-coffee ./apps/demo-coffee
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @alibi/domain --filter @alibi/plugin-contract --filter @alibi/plugin-sql --filter @alibi/plugin-redis --filter @alibi/sdk-node --filter @alibi/demo-coffee build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /repo /repo
WORKDIR /repo/apps/demo-coffee
EXPOSE 4200
CMD ["node", "dist/server.js"]
