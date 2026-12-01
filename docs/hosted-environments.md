# Hosted environments

> [Docs index](./README.md) · [Architecture](./architecture-mvp.md) · [SDK guide](./sdk-guide.md)

Alibi still defaults to **BYO staging** — point the SDK at your sandbox. Hosted environments are an **optional** path when you want Alibi (or a compose template) to provision a disposable data plane.

## Providers

| Provider | Meaning |
|----------|---------|
| `compose` | Local/docker-compose template (`docker/hosted.example.json`) |
| `managed` | Future Alibi-managed cloud slots (API shape ready; provision stub today) |
| `byo` | Register an existing staging URL as a named hosted env |

## Config

Copy or point at the template:

```bash
export ALIBI_HOSTED_TEMPLATE=./docker/hosted.example.json
# optional overrides
export ALIBI_HOSTED_BASE_URL=http://127.0.0.1:4100
export ALIBI_HOSTED_APP_URL=http://127.0.0.1:4200
```

Template fields: `provider`, `name`, `isolationMode`, `composeFile`, `services` (app/postgres/redis/kafka/minio), `env`.

## Control-plane API

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/hosted/template` | Resolved template JSON |
| `GET` | `/api/projects/:id/hosted-envs` | List envs |
| `POST` | `/api/projects/:id/hosted-envs` | Create (`name`, `provider`, …) |
| `GET` | `/api/hosted-envs/:id` | Detail |
| `POST` | `/api/hosted-envs/:id/provision` | Provision (local stub → `ready` + endpoints) |
| `POST` | `/api/hosted-envs/:id/stop` | Mark stopped |

Demo seed creates `local-demo` for `demo-coffee` on control-plane boot.

## SDK wiring

Once `ready`, copy endpoints into the target app env (`DATABASE_URL`, `REDIS_URL`, optional Kafka/S3/queue prefixes). Isolation modes **1–6** still apply inside the hosted slot (default warm pool; 5–6 use logical/local fallbacks when cluster/Neon credentials are absent).

## Deferred

- Real managed cloud provisioner + billing
- Async provision jobs / webhooks
- Auto-inject endpoints into Record Start
