# Alibi.AI

[![CI](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Status](https://img.shields.io/badge/status-early%20alpha-orange.svg)](#status)

## What is Alibi?

**Alibi.AI is a living contract of API side effects.**  
A short SDK in your backend records each inbound API call together with the SQL/Redis (and optional Kafka/S3/queue) mutations that happened in that request span. Later, **verify-live** restores a versioned **baseline**, replays the case against real sandbox stores, and diffs touched rows/keys. Drift fails the run — resolve with **approve**, **re-record**, or **fix**.

Alibi is **not** a Postman clone, **not** mock-replay of your database, and **not** browser E2E as the source of truth. You bring your own staging sandbox; the control plane stores cases, baselines, and runs.

Keywords for discovery: *API contract testing*, *record/replay with SQL/Redis side effects*, *verify-live*, *mutation contracts*, *baseline restore*, *sandbox isolation*, *approve golden side effects*.

| Jump to | |
|---------|---|
| [Coffee-shop story](#why-mocks-alone-fail-coffee-shop-story) | [Quickstart](#quickstart) · [SDK](#sdk-integration) |
| [Record → verify → approve](#record--verify-live--approve) | [Isolation 1–6](#sandbox-isolation-modes-16) · [CI](#ci) |
| [Competitor comparison](#when-to-use-alibi-vs-other-tools) | [FAQ](./docs/faq.md) · [llms.txt](./llms.txt) · [Docs site](./docs-site/) · [Docs](#documentation) |

---

## Why mocks alone fail (coffee-shop story)

Junnu walks the coffee shop API: `GET /menu` → `POST /orders` → `POST /orders/:id/pay`.

1. **Order** inserts a row in Postgres and sets a Redis status key.
2. **Pay** inserts a payment row and updates that Redis key to `paid`.

With **mocks alone** (WireMock, VCR, Keploy-style dependency mocks), a regression that still returns `200 OK` but writes the wrong payment amount, skips the Redis update, or double-inserts a row can still **pass**. The HTTP shape looked fine; the stores drifted.

With **Alibi**, Junnu’s journey becomes a saved **case** pinned to a **baseline**. Verify-live restores the baseline, hits the real sandbox Postgres/Redis, and fails if the mutations/reads do not match the contract. Meanwhile Laddu can record an espresso checkout in a **separate** sandbox (`sandboxId`); once Junnu saves, Laddu sees the shared case and can run verify-live on it.

Full narrative: [docs/use-cases.md](./docs/use-cases.md).

---

## Coding agents

Use the [Alibi skill, CLI and MCP server](skills/alibi/README.md) to record trusted API journeys and verify observed side effects before and after a change. The developer preview runs locally and defaults to read-only access. See [release packaging](docs/agent-marketplace.md).

## Quickstart

### 1. Start the stack

Requires Docker installed and running. Full requirements: [docs/developer-quickstart.md](./docs/developer-quickstart.md).

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
docker compose up --build
```

| Service | URL |
|---------|-----|
| Control plane UI + API | http://127.0.0.1:4100 |
| **Corner Cup** coffee shop website | http://127.0.0.1:4200/ |
| Coffee API (fail-closed without sandbox) | same host — `/menu`, `/orders`, … |
| Demo coffee (Express API, optional) | `docker compose --profile node up` → :4201 |
| Postgres | `postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox` (schema `alibi_sandbox`) |
| Redis | `redis://127.0.0.1:6379/1` (prefix `alibi:`) |

### 2. Record from the coffee shop

1. Open http://127.0.0.1:4100 → **Record** → **As Junnu** → **Start**.
2. **Corner Cup** opens with session/sandbox query params; order a latte → pay. Steps stream into the Record timeline.
3. **Stop** → **Save as case**. Use **Open Corner Cup** if the browser blocked the popup.

### 3. Smoke: record → verify-live

```bash
./scripts/smoke_record_verify.sh
```

What the script does, in order (as **Junnu**):

1. Seeds menu data and captures a **baseline** (SQL + Redis snapshot).
2. Starts Junnu’s **Record** session (`recorder: junnu`, warm-pool checkout, `x-alibi-api-key: junnu-key-demo`).
3. Drives `/menu` → `/orders` → `/orders/:id/pay` with `x-alibi-sandbox: 1` and the session/sandbox headers.
4. **Saves a case** from Junnu’s session (now project-shared).
5. Runs **verify-live** (control plane replays with `x-alibi-mode: verify`; SDK restores baseline, diffs, reports the run — Laddu could run this next).

Open http://127.0.0.1:4100 to inspect Junnu’s case, step timeline, and run diffs.

Prove concurrent isolation (Junnu + Laddu each get a distinct `sandboxId`): `./scripts/smoke_junnu_laddu_sandboxes.sh`.  
Isolation 5–6 smoke: `./scripts/smoke_isolation_56.sh`.

More detail: [docs/developer-quickstart.md](./docs/developer-quickstart.md).

---

## Record → verify-live → approve

```
Baseline ──► Record (private session) ──► Save case (shared)
                                              │
                                              ▼
                                    Verify-live (real stores)
                                              │
                         ┌────────────────────┼────────────────────┐
                         ▼                    ▼                    ▼
                      Approve              Re-record              Fix code
                   (update golden)       (new path/case)      (then re-verify)
```

1. **Baseline** — versioned SQL+Redis (plugin) snapshot; cases pin a baseline version.
2. **Record** — Junnu’s live session stays private to him; each inbound API = one step with observed mutations/reads.
3. **Save case** — case becomes project-shared (Laddu can open Junnu’s saved case; he could not peek at Junnu’s *live* session).
4. **Verify-live** — restore baseline → replay steps against real sandbox → diff touched rows/keys (Junnu or Laddu).
5. **Resolve** — approve (update golden), re-record, suppress a volatile field, or fix the product code.

Mark sandbox traffic with `x-alibi-sandbox: 1` and `x-alibi-sandbox-id` from Record Start (fail-closed by default). Seed demo keys: `junnu-key-demo` / `laddu-key-demo`.

---

## SDK integration

Python-first; Node Express has parity for SQL/Redis/Kafka/S3/queue plugins.

### Python (FastAPI)

```bash
pip install -e "python/alibi_sdk[plugins]"
```

```python
import os
from fastapi import FastAPI
from alibi_sdk import alibi, create_postgres_plugin, create_redis_plugin

sql = create_postgres_plugin(
    connection_string=os.environ["DATABASE_URL"],
    schema="alibi_sandbox",
)
redis = create_redis_plugin(
    url=os.environ["REDIS_URL"],
    prefix="alibi:",
    db=1,
)

alibi.init(
    project="my-service",
    plugins=[sql, redis],
    control_plane_url=os.environ.get("ALIBI_CONTROL_PLANE_URL"),
)

app = FastAPI()
app.middleware("http")(alibi.middleware)

# In handlers — use wrappers so observe() sees mutations/reads:
# await sql.execute("INSERT INTO orders ...", ...)
# await redis.set(f"order:{id}", {...})
```

### Node (Express)

```ts
import { alibi } from "@alibi/sdk-node";
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

const sql = createPostgresPlugin({
  connectionString: process.env.DATABASE_URL,
  schema: "alibi_sandbox",
});
const redis = createRedisPlugin({
  url: process.env.REDIS_URL,
  prefix: "alibi:",
  db: 1,
});

alibi.init({ project: "my-service", plugins: [sql, redis] });
app.use(alibi.middleware());
```

| Env | Purpose |
|-----|---------|
| `ALIBI_MODE` | `off` (default) · `record` · `verify` |
| `ALIBI_CONTROL_PLANE_URL` | Control plane base URL |
| `ALIBI_SESSION_ID` / `ALIBI_RUN_ID` / `ALIBI_CASE_ID` | Session/run binding (also headers) |
| `ALIBI_SANDBOX_HEADER` | Sandbox marker header name (default `x-alibi-sandbox`) |
| `ALIBI_FAIL_CLOSED` | `1` (default) — require sandbox header in record/verify |

Full env table, plugins, and APIs: [docs/sdk-guide.md](./docs/sdk-guide.md).

---

## Sandbox isolation modes (1–6)

| # | Mode | When to use |
|---|------|-------------|
| 1 | `schema_prefix` | Shared Postgres instance; isolate with schema + Redis key prefix |
| 2 | `dedicated_db` | Stronger isolation: dedicated DB + Redis DB index |
| 3 | `warm_pool` | **Default.** Checkout a pre-warmed (1) or (2) slot on Record Start |
| 4 | `docker_session` | Per-session Compose project (`docker-compose.sandbox.yml`) |
| 5 | `k8s_job` | Per-session Kubernetes Pod + Service (`k8s/sandbox/`); logical binding if no cluster |
| 6 | `branch_db` | Branchable Postgres (`local` TEMPLATE or Neon) + Redis prefix |

Junnu ≠ Laddu: concurrent Records check out distinct `sandboxId`s so latte and espresso never share schema/prefix. Details for 5–6: [docs/isolation-modes-56.md](./docs/isolation-modes-56.md).

---

## CI

- **Default:** immediate verify-live on PR (`.github/workflows/verify-live.yml`).
- **Also:** queued batch of PRs/pushes (`.github/workflows/verify-queued.yml`).
- Artifacts: junit + SARIF. Gate on **side-effect diffs**, not HTTP-only.

Repo CI (`ci.yml`) builds, typechecks, and runs Python/Node tests.

---

## When to use Alibi vs other tools

Honest short form — full matrix in [docs/competitive-landscape.md](./docs/competitive-landscape.md).

| Tool family | Use it when… | Prefer Alibi when… |
|-------------|--------------|-------------------|
| **Pact** / schema contracts | You need consumer–provider **message shape** compatibility | You need **store side-effect** contracts (SQL/Redis mutations), not only response JSON |
| **WireMock / MockServer / Hoverfly** | You must stub **dependencies** (HTTP) for fast unit/service tests | You must prove **your** service still mutates real sandbox state correctly |
| **VCR / cassettes** | Outbound HTTP should be deterministic and offline | Side effects live in **your** DB/Redis, not only in recorded HTTP |
| **Playwright / Cypress** | UI journeys and browser assertions matter | Backend mutation contracts are the gate; browser drive is optional authoring only |
| **Keploy / Tusk Drift / Speedscale** | You want record → **mock deps** → fast replay | You want record → **baseline restore → verify-live** on real stores |
| **Testcontainers** | You need disposable real Postgres/Redis in tests | You also need traffic **recording**, mutation contracts, and approve/re-record UX |
| **Snapshot / ApprovalTests** | You already serialize the golden artifact yourself | You want **automatic span capture** of mutations tied to inbound APIs |

Alibi’s edge: **live side-effect sandboxes + case/approve flow**. Closest record/replay tools optimize for side-effect-free mocks; Alibi optimizes for proving real store effects still match.

---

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
docs/                Guides, FAQ, use cases, competitive landscape
docs-site/           Mintlify docs (MDX + OpenAPI) + GitHub Pages static mirror
llms.txt             LLM-oriented product/API summary
```

---

## Status

Early alpha. Core verify-live loop ships; packages are not on npm/PyPI yet.

| Works | Still deferred |
|-------|----------------|
| Python + Node SDK record/verify (observe, upload, baseline restore, diff, report) | Published npm / PyPI |
| Postgres + Redis plugins both languages; isolation modes **1–6** (default warm pool) | Managed cloud provisioner (API shape exists) |
| Kafka / S3 / queue plugins (in-memory defaults; factory hooks for real adapters) | Real broker/AWS adapters beyond hooks |
| Control plane: sessions, save-case, baselines, runs, approve, re-record, verify-live | Contract-only (non-live) verify mode |
| Hosted env API + compose template + Hosted UI | Full Playwright verify replay of browser steps |
| Browser drive + `/recorder.js` → case steps (documentary in verify-live) | Richer ignore-rule engine |
| Auth/tenancy, fail-closed sandbox, observability/redaction, CI immediate+queued | OIDC alongside API keys |
| Resilience: pool orphan reaper, offline CP queue, CP/pool backoff | |
| FastAPI + Express demos + `docker compose up` | |

Locked product decisions: [docs/architecture-mvp.md](./docs/architecture-mvp.md).

---

## Documentation

**Site (Mintlify):** [`docs-site/`](./docs-site/) — preview with `cd docs-site && npx mint@latest dev`.  
Preferred host: Mintlify Free at [alibi.itsdote.tech](https://alibi.itsdote.tech/). GitHub Pages remains a Mintlify-like static fallback at [valid22.github.io/alibi-ai](https://valid22.github.io/alibi-ai/).

| Doc | Contents |
|-----|----------|
| [Developer quickstart](./docs/developer-quickstart.md) | Numbered compose + record → verify |
| [SDK guide](./docs/sdk-guide.md) | Integration, env, isolation, resilience |
| [Use cases](./docs/use-cases.md) | Coffee-shop narrative vs mocks alone |
| [FAQ](./docs/faq.md) | Short answers for humans and LLMs |
| [Competitive landscape](./docs/competitive-landscape.md) | Fair comparison + “use X when” |
| [Isolation modes 5–6](./docs/isolation-modes-56.md) | k8s Job/Pod + branch DBs |
| [Hosted environments](./docs/hosted-environments.md) | Optional compose/managed staging |
| [Browser recording](./docs/browser-recording.md) | UI actions → case steps |
| [Architecture & MVP](./docs/architecture-mvp.md) | Domain model and locked decisions |
| [llms.txt](./llms.txt) / [docs/llms.md](./docs/llms.md) | LLM discovery summaries |

## License

[MIT](./LICENSE)
