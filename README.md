# Alibi.AI

[![CI](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Status](https://img.shields.io/badge/status-early%20alpha-orange.svg)](#status)

**Living contracts of API side effects.**

Alibi records ordered inbound API calls with in-span SQL/Redis mutations and selective reads, then **verify-live** against that contract on a restored baseline. Drift fails a run — resolve with **approve**, **re-record**, or **fix**.

Not a request/response client. Not mock-replay of your database. Backend SDK capture only; you bring your own staging sandbox.

→ Positioning: [docs/competitive-landscape.md](./docs/competitive-landscape.md)

## Quickstart (Python + Docker)

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
docker compose up --build
```

| Service | URL |
|---------|-----|
| Control plane UI + API | http://127.0.0.1:4100 |
| Demo coffee (FastAPI) | http://127.0.0.1:4200 |
| Postgres sandbox DB | `postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox` (schema `alibi_sandbox`) |
| Redis sandbox | `redis://127.0.0.1:6379/1` (prefix `alibi:`) |

Smoke record → verify:

```bash
./scripts/smoke_record_verify.sh
```

Mark sandbox traffic with `x-alibi-sandbox: 1` and `x-alibi-sandbox-id` from Record Start.

**Isolation modes (shipped):** (1) schema+prefix · (2) dedicated DB+Redis DB · (3) **warm pool (default)** · (4) per-session Docker (`docker-compose.sandbox.yml`) · (5) k8s Job/Pod (`k8s/sandbox/`) · (6) branchable Postgres + Redis prefix (`local` or Neon). Concurrent recorders (Alice/Bob) each check out a distinct `sandboxId`. Modes 5–6 degrade to logical/local bindings when cluster/Neon credentials are absent — see `k8s/sandbox/README.md` and `./scripts/smoke_isolation_56.sh`.

## SDK (Python-first)

```bash
pip install -e "python/alibi_sdk[plugins]"
```

```python
from alibi_sdk import alibi, create_postgres_plugin, create_redis_plugin

alibi.init(
    project="my-service",
    plugins=[
        create_postgres_plugin(connection_string=os.environ["DATABASE_URL"]),
        create_redis_plugin(url=os.environ["REDIS_URL"]),
    ],
)
app.middleware("http")(alibi.middleware)
```

Use plugin wrappers (`sql.execute` / `redis.set`, …) inside handlers so mutations and span reads are observed. Env: `ALIBI_MODE`, `ALIBI_CONTROL_PLANE_URL`, `ALIBI_SESSION_ID` / `ALIBI_RUN_ID` / `ALIBI_CASE_ID`, `ALIBI_SANDBOX_HEADER`.

Node Express middleware (`@alibi/sdk-node`) + `@alibi/plugin-sql` / `@alibi/plugin-redis` match the Python path (isolation modes 1–4, fail-closed sandbox, redaction, baselines, observability). Express demo: `apps/demo-coffee` (compose profile `node` on :4201).

Details: [docs/sdk-guide.md](./docs/sdk-guide.md) · [docs/developer-quickstart.md](./docs/developer-quickstart.md)

## Repository layout

```
apps/
  control-plane/     Case-first UI + API (memory + optional ALIBI_DATA_DIR JSON)
  demo-coffee-py/    FastAPI coffee shop (Postgres + Redis) — primary demo
  demo-coffee/       Express coffee shop (Postgres + Redis) — Node parity
packages/
  domain/            Shared types
  plugin-contract/   snapshot · observe · diff · restore + sandbox ALS
  plugin-sql/        PostgreSQL plugin (pg)
  plugin-redis/      Redis plugin (node-redis; hashes/streams)
  plugin-kafka/      Kafka plugin (in-memory + prefix isolation)
  plugin-s3/         S3/object plugin (in-memory + prefix isolation)
  plugin-queue/      Generic queue plugin (FIFO observe/snapshot/restore)
  sdk-node/          Express middleware (record/verify → control plane)
python/
  alibi_sdk/         FastAPI SDK + SQL/Redis/Kafka/S3/queue plugins + pytest
docker-compose.yml   demo + Postgres + Redis + control plane
docker/hosted.example.json   Hosted-env template
docs/
```

## Status

| Works | Gaps / deferred |
|-------|-----------------|
| Python + Node SDK record/verify (observe, upload, baseline restore, diff, report) | Isolation 5–6 (k8s / branch DBs) |
| Postgres + Redis plugins both languages (isolation modes 1–4; default warm pool) | Real broker/AWS adapters beyond factory hooks |
| Kafka / S3 / queue plugins (observe · snapshot · restore; in-memory defaults) | Managed cloud provisioner |
| Control plane: sessions, save-case, baselines+snapshot, runs, approve, re-record, verify-live | Published npm / PyPI |
| Hosted env API + compose template + Hosted UI | Full Playwright verify replay |
| Browser drive + `/recorder.js` → case steps | Richer ignore-rule engine |
| Auth/tenancy, fail-closed sandbox, observability/redaction, CI immediate+queued | |
| Resilience: pool orphan reaper, offline CP queue, CP/pool backoff | |
| FastAPI + Express demos + `docker compose up` sandbox | |

Locked product decisions: [docs/architecture-mvp.md](./docs/architecture-mvp.md).

## Documentation

| Doc | Contents |
|-----|----------|
| [Developer quickstart](./docs/developer-quickstart.md) | Compose + record → verify |
| [SDK guide](./docs/sdk-guide.md) | Integration + honesty matrix |
| [Hosted environments](./docs/hosted-environments.md) | Optional compose/managed staging |
| [Browser recording](./docs/browser-recording.md) | UI actions → case steps |
| [Architecture & MVP](./docs/architecture-mvp.md) | Domain model, scope |
| [Competitive landscape](./docs/competitive-landscape.md) | Verify-live vs mock-replay |

## License

[MIT](./LICENSE)
