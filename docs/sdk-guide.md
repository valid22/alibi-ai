# Alibi.AI SDK guide

> [Docs index](./README.md) · [Quickstart](./developer-quickstart.md) · [FAQ](./faq.md) · [Use cases](./use-cases.md) · [Architecture](./architecture-mvp.md)

Integration guide for the SDK **as shipped** in this repo. Python is the reference implementation; Node mirrors the middleware ↔ control-plane path with SQL/Redis/Kafka/S3/queue plugin parity.

**What is Alibi (one line):** living contracts of API side effects — record inbound APIs + store mutations, then **verify-live** on a restored baseline.

## Packages

| Package | Role |
|---------|------|
| `alibi-sdk` (Python) | FastAPI middleware + Postgres/Redis/Kafka/S3/queue plugins |
| `@alibi/sdk-node` | Express middleware (record/verify → control plane) |
| `@alibi/plugin-contract` | Plugin interface + sandbox ALS / observation buffer |
| `@alibi/plugin-sql` / `@alibi/plugin-redis` | Node Postgres (`pg`) + Redis (hashes/streams) |
| `@alibi/plugin-kafka` / `@alibi/plugin-s3` / `@alibi/plugin-queue` | Kafka, object store, generic queue (in-memory defaults) |
| `@alibi/domain` | Shared TypeScript types |

Install: monorepo-local (`pip install -e python/alibi_sdk[plugins]` / `pnpm` workspace). No published npm/PyPI yet.

## Modes (`ALIBI_MODE`)

| Mode | Behavior |
|------|----------|
| `off` (default) | No-op. Use in production. |
| `record` | Sandbox requests only: observe plugins, upload step when session id is set |
| `verify` | Sandbox requests only: restore baseline once per run id, diff vs case steps, report run steps |

Per-request override (when sandbox header present): `x-alibi-mode: record|verify|off`.

## Sandbox marker (fail-closed)

- Default header: `x-alibi-sandbox` (override via `init` / `ALIBI_SANDBOX_HEADER`)
- **Fail-closed (default):** record/verify without the header → **403**
- Escape hatches: `ALIBI_FAIL_CLOSED=0` or `ALIBI_RECORD_ALL=1` (record only)
- Connection pools are pinned by schema/DB + Redis prefix (no cross-sandbox reuse)
- Pair with dedicated SQL schema/DB and Redis DB or key prefix

## Production foundations

| Area | Behavior |
|------|----------|
| Auth / tenancy | API keys (`x-alibi-api-key` / Bearer). Live Record sessions private to recorder (Junnu’s live session ≠ Laddu’s view); saved cases/runs shared project-wide. Approve requires role + audit. Seed demos: `junnu-key-demo` / `laddu-key-demo`. |
| Baselines | Object-store refs under `ALIBI_OBJECT_STORE_DIR`, sha256 checksums, schema fingerprints, `POST …/baselines/rebase` |
| CI | Default **immediate** verify-live Action; optional **queued** batch (`verify-queued.yml`). Artifacts: junit + SARIF |
| Observability | Spans/metrics (`alibi.observability.metrics`); secret redaction on step bodies/SQL (`ALIBI_REDACT=1`) |
| App coverage | Python: SQLAlchemy plugin (commit/rollback-aware observe — flush on outermost commit, discard on rollback); Node: `pg` wrappers. Redis hashes + streams on both (`hset`/`hgetall`/`xadd`/`xread`) |
| Extra plugins | Kafka produce/consume · S3 put/get/delete · queue enqueue/dequeue — snapshot/restore with sandbox prefixes |
| Hosted envs | Optional compose/managed path — [hosted-environments.md](./hosted-environments.md) |
| Browser recording | Control-plane Browser drive + `/recorder.js` — [browser-recording.md](./browser-recording.md) |
| Policy | Retention, PII scrub, approve roles, env promotion (`GET/PUT /projects/:id/policy`) |

## Environment

| Variable | Purpose |
|----------|---------|
| `ALIBI_MODE` | `off` \| `record` \| `verify` |
| `ALIBI_CONTROL_PLANE_URL` | Control plane base (with or without `/api`) |
| `ALIBI_SESSION_ID` | Record session (also `x-alibi-session-id`) |
| `ALIBI_RUN_ID` / `ALIBI_CASE_ID` | Verify run (also headers) |
| `ALIBI_SANDBOX_HEADER` | Sandbox marker header name |
| `ALIBI_FAIL_CLOSED` | `1` (default) require sandbox header |
| `ALIBI_REDACT` | `1` (default) redact secrets/PII in recorded steps |
| `ALIBI_DATA_DIR` | Control plane JSON persistence directory |
| `ALIBI_OBJECT_STORE_DIR` | Baseline object storage root |
| `DATABASE_URL` / `REDIS_URL` | Demo + plugin connections |

## FastAPI (Python)

```python
from alibi_sdk import alibi, create_postgres_plugin, create_redis_plugin
from alibi_sdk import create_kafka_plugin, create_s3_plugin, create_queue_plugin

sql = create_postgres_plugin(connection_string=DATABASE_URL, schema="alibi_sandbox")
redis = create_redis_plugin(url=REDIS_URL, prefix="alibi:", db=1)
kafka = create_kafka_plugin(topic_prefix="alibi.")
s3 = create_s3_plugin(bucket="alibi", prefix="alibi/")
queue = create_queue_plugin(queue_name="orders", prefix="alibi:")

alibi.init(project="my-service", plugins=[sql, redis, kafka, s3, queue])
app.middleware("http")(alibi.middleware)

# In handlers — use wrappers so observe() sees mutations/reads:
await sql.execute("INSERT INTO orders ...", ...)
await redis.set(f"order:{id}", {...})
await kafka.produce("orders", {"id": id})
await s3.put(f"receipts/{id}.json", {"total": 9})
await queue.enqueue({"sku": "latte"})
```

Reference app: `apps/demo-coffee-py`.

## Express (Node)

```ts
import { alibi } from "@alibi/sdk-node";
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";
import { createKafkaPlugin } from "@alibi/plugin-kafka";
import { createS3Plugin } from "@alibi/plugin-s3";
import { createQueuePlugin } from "@alibi/plugin-queue";

const sql = createPostgresPlugin({
  connectionString: process.env.DATABASE_URL,
  schema: "alibi_sandbox",
});
const redis = createRedisPlugin({
  url: process.env.REDIS_URL,
  prefix: "alibi:",
  db: 1,
});
const kafka = createKafkaPlugin({ topicPrefix: "alibi." });
const s3 = createS3Plugin({ bucket: "alibi", prefix: "alibi/" });
const queue = createQueuePlugin({ queueName: "orders", prefix: "alibi:" });

alibi.init({ project: "my-service", plugins: [sql, redis, kafka, s3, queue] });
app.use(alibi.middleware());

// In handlers — use wrappers so observe() sees mutations/reads:
await sql.execute("INSERT INTO orders ...", ...);
await redis.set(`order:${id}`, {...});
await kafka.produce("orders", { id });
await s3.put(`receipts/${id}.json`, { total: 9 });
await queue.enqueue({ sku: "latte" });
```

Reference app: `apps/demo-coffee` (compose profile `node` on :4201).

## Control plane APIs (SDK-facing)

```
POST /api/projects/:id/sessions
POST /api/sessions/:id/steps
POST /api/sessions/:id/browser-steps      # UI/browser actions → case steps
POST /api/sessions/:id/stop
POST /api/sessions/:id/save-case
POST /api/projects/:id/baselines          # includes inline snapshot payload
POST /api/baselines/:id/activate
POST /api/projects/:id/runs
POST /api/runs/:id/steps
POST /api/runs/:id/finish
POST /api/projects/:id/verify-live        # { caseId, targetBaseUrl }
POST /api/cases/:id/approve               # { runId }
POST /api/cases/:id/re-record
GET  /api/projects/:id/hosted-envs
POST /api/hosted-envs/:id/provision
```

## Implemented vs deferred

| Capability | Python | Node |
|------------|--------|------|
| Middleware off/record/verify + sandbox gate | Yes | Yes |
| Control plane step upload / run report | Yes | Yes |
| SQL observe / snapshot / restore | Yes (asyncpg wrappers) | Yes (`pg` wrappers) |
| Redis observe / snapshot / restore | Yes (redis-py wrappers) | Yes (node-redis; hashes/streams) |
| Kafka / S3 / queue observe / snapshot / restore | Yes (in-memory defaults) | Yes (in-memory defaults) |
| Fail-closed + redaction + observability | Yes | Yes |
| Isolation modes 1–6 (default warm pool) | Yes | Yes |
| verify-live orchestration | CP API | CP API |
| Approve / re-record APIs | Yes | Yes (same CP) |
| Hosted env hooks + browser recording | CP API / UI | CP API / UI |
| Compose sandbox demo | `demo-coffee-py` | `demo-coffee` (profile `node`) |

## Isolation modes

| Mode | Key | Behavior |
|------|-----|----------|
| 1 | `schema_prefix` | Dedicated SQL schema + Redis key prefix |
| 2 | `dedicated_db` | Dedicated Postgres database + Redis DB index |
| 3 | `warm_pool` | **Default.** Record Start checks out a pre-warmed (1) or (2) slot |
| 4 | `docker_session` | Per-session `docker-compose.sandbox.yml` project |
| 5 | `k8s_job` | Per-session k8s Pod+Service (`k8s/sandbox/`); logical binding if kubectl/cluster absent |
| 6 | `branch_db` | Branchable Postgres (`ALIBI_BRANCH_PROVIDER=local|neon`) + Redis prefix |

```bash
# Concurrent recorders — Junnu and Laddu each get a distinct sandboxId
curl -X POST .../projects/demo-coffee/sessions \
  -H 'x-alibi-api-key: junnu-key-demo' \
  -H 'content-type: application/json' \
  -d '{"recorder":"junnu","isolationMode":"warm_pool"}'
curl -X POST .../projects/demo-coffee/sessions \
  -H 'x-alibi-api-key: laddu-key-demo' \
  -H 'content-type: application/json' \
  -d '{"recorder":"laddu","isolationMode":"warm_pool"}'
```

Drive each brother’s traffic with his own `x-alibi-sandbox-id` (SDK binds schema/prefix/DB for plugins). After Junnu saves a case, Laddu can list/run it project-wide.

Pool APIs: `GET/POST /api/projects/:id/sandboxes`, `POST .../sandboxes/warm`, `POST .../sandboxes/pool`, `POST .../sandboxes/reap` (orphan reaper; also `POST /api/sandboxes/reap`).

### Resilience

| Concern | Behavior | Env / API |
|---------|----------|-----------|
| Orphan reaper | Reclaims `checked_out` sandboxes with missing/stopped sessions or past TTL; background interval on CP | `ALIBI_SANDBOX_ORPHAN_TTL_MS`, `ALIBI_SANDBOX_REAP_INTERVAL_MS`, `POST …/sandboxes/reap` |
| Pool wait/backoff | Optional wait with jitter before overflow-create on warm-pool checkout | `ALIBI_POOL_WAIT_MS`, `poolWaitMs` on session start / pool config |
| CP retry | SDK retries transient transport/5xx with full-jitter backoff | `ALIBI_CP_MAX_RETRIES`, `ALIBI_CP_BACKOFF_BASE_MS`, `ALIBI_CP_BACKOFF_MAX_MS` |
| Offline queue | Queueable writes (steps, run results, stop/finish) buffer when CP is down; flush on recovery | `ALIBI_OFFLINE_QUEUE`, `ALIBI_OFFLINE_QUEUE_PATH`, `ALIBI_OFFLINE_QUEUE_MAX` |
| Idempotent stop/release | Double-stop and double-release are safe | — |
