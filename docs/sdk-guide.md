# Alibi.AI SDK guide

> [Docs index](./README.md) · [Quickstart](./developer-quickstart.md) · [Architecture](./architecture-mvp.md)

Integration guide for the SDK **as shipped** in [valid22/alibi-ai](https://github.com/valid22/alibi-ai). Describes real code, not the full MVP roadmap.

Alibi sits in your backend process, scopes work to an inbound request span, and (when wired) records mutations + selective reads via plugins. It does **not** mock your database — you bring your own sandbox (BYO staging).

## Packages

| Package | Role |
|---------|------|
| `@alibi/sdk-node` | Express middleware (`alibi.init` + `alibi.middleware()`) |
| `alibi-sdk` (Python) | FastAPI / Starlette HTTP middleware |
| `@alibi/plugin-contract` | Plugin interface: `snapshot` · `observe` · `diff` · `restore` |
| `@alibi/plugin-sql` | PostgreSQL plugin **stub** (`createPostgresPlugin`) — Node only |
| `@alibi/plugin-redis` | Redis plugin **stub** (`createRedisPlugin`) — Node only |
| `@alibi/domain` | Shared TypeScript types |

Install today is monorepo-local (`pnpm` workspace / `pip install -e python/alibi_sdk`). No published npm/PyPI release yet. There are **no** Python SQL/Redis plugin packages.

## How it works

```
Inbound HTTP request
        │
        ▼
  SDK middleware  ←── ALIBI_MODE=off|record|verify
        │
        ├── off (or not init'd) → pass through (no span)
        ├── record / verify → create span ids, set x-alibi-span-id
        └── plugins[] registered at init (not yet called on the request path)
        │
        ▼
  Your handlers (Express / FastAPI)
```

### Modes (`ALIBI_MODE`)

| Mode | Behavior today |
|------|----------------|
| `off` (default) | Middleware is a no-op. Use in production. |
| `record` | Creates a span; sets `x-alibi-span-id`. Does **not** observe plugins or upload a step. |
| `verify` | Same span header when sandbox traffic is marked. Does **not** restore baselines, diff, or report a run. |

Mode is read from the process environment on each request. Invalid values fall back to `off`.

### Spans

When active, middleware builds:

- `spanId` — new UUID; also returned as `x-alibi-span-id`
- `requestId` — from inbound `x-request-id`, or a new UUID
- `projectId` — from `alibi.init({ project })`
- `mode` — current `ALIBI_MODE`

One inbound API call is intended to be one **step**; plugins will attach observations to that span. Attachment on the request path is still TODO.

### Sandbox marker

Isolation is **mode flag + sandbox header** (tenant markers planned, not implemented).

- Default header: `x-alibi-sandbox`
- Configurable via `alibi.init({ sandboxHeader })` (Node) or `sandbox_header=` (Python)
- **Verify:** missing header → pass through, no span
- **Record:** span is created even without the header today; still prefer sending it

`.env.example` key `ALIBI_SANDBOX_HEADER` is documentation-only — SDKs do **not** read that env var; change the header via `init` options.

### Plugins

Contract (`@alibi/plugin-contract` / Python `Plugin`):

1. **`snapshot`** — capture a baseline slice  
2. **`observe`** — mutations + in-span reads for the current request  
3. **`diff`** — expected (case golden) vs actual  
4. **`restore`** — reset sandbox to a snapshot handle  

Node factories:

```ts
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

createPostgresPlugin({ connectionString, schema }); // default schema: alibi_sandbox
createRedisPlugin({ url, prefix, db });             // defaults: prefix alibi:, db 1
```

**Stub reality:** constructors return objects that implement the interface, but `observe` returns empty mutations/reads, `snapshot` returns a fake `ref`, `diff` does JSON-equality on empty arrays, and `restore` is a no-op. No `pg` / Redis clients are opened. Demo coffee registers these plugins for shape only.

## Integration: Express (Node)

```ts
import express from "express";
import { alibi } from "@alibi/sdk-node";
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

alibi.init({
  project: "my-service",
  plugins: [
    createPostgresPlugin({ connectionString: process.env.DATABASE_URL }),
    createRedisPlugin({ url: process.env.REDIS_URL }),
  ],
  // optional: controlPlaneUrl, sandboxHeader
});

const app = express();
app.use(express.json());
app.use(alibi.middleware()); // after body parsers; before routes
```

Reference app: `apps/demo-coffee`. Depend with `"@alibi/sdk-node": "workspace:*"`. Build with `pnpm build` so `dist/` exists.

## Integration: FastAPI (Python)

```python
from fastapi import FastAPI
from alibi_sdk import alibi

alibi.init(
    project="my-service",
    plugins=[],  # or custom Plugin subclasses; no SQL/Redis packages yet
)

app = FastAPI()
app.middleware("http")(alibi.middleware)
```

```bash
pip install -e "python/alibi_sdk[dev]"
```

Python ships a minimal `Plugin` base with the same four methods as no-ops / empty results.

## Environment variables

| Variable | Used by | Purpose |
|----------|---------|---------|
| `ALIBI_MODE` | Both SDKs | `off` \| `record` \| `verify` (default `off`) |
| `ALIBI_CONTROL_PLANE_URL` | Both SDKs at `init` | Default for control-plane URL. **Not used for HTTP calls yet.** |
| `ALIBI_PROJECT_ID` | `demo-coffee` only | Passed into `alibi.init({ project })` |
| `ALIBI_CP_PORT` / `ALIBI_CP_HOST` | Control plane | Listen address (default `127.0.0.1:4100`) |
| `DEMO_PORT` | Demo coffee | Listen port (default `4200`) |
| `DATABASE_URL` / `REDIS_URL` | Demo → plugin options | Stored on stub plugins; no live connections |

## Control plane (sibling)

The SDK is meant to talk to the control plane for recorded steps and verify runs. **That upload/report path is not implemented.**

What works in `apps/control-plane` today:

- In-memory store (lost on process restart)
- Seeded project `demo-coffee` with suites, cases, baselines, and sample runs
- Record session API: start → append steps → stop
- Case-first UI: Cases, Record, Baseline, Runs
- Side-by-side JSON diffs with **field-pick** (click a JSON field to inspect)
- **Floating approval queue** — stage approve/reject in the UI; Confirm writes to `sessionStorage` (no backend approve API)

Useful routes:

```
GET  /api/projects
GET  /api/projects/:id/cases
GET  /api/cases/:id
POST /api/projects/:id/sessions
POST /api/sessions/:id/steps
POST /api/sessions/:id/stop
GET  /api/sessions/:id
GET  /api/runs
```

Until the SDK posts steps automatically, append steps with HTTP (see [developer-quickstart.md](./developer-quickstart.md)).

## Implemented vs stubbed

| Capability | Status |
|------------|--------|
| `alibi.init` + Express / FastAPI middleware | **Implemented** |
| Modes `off` \| `record` \| `verify` | **Implemented** (mode switching + span header only) |
| Sandbox header gating (verify) | **Implemented** |
| `x-alibi-span-id` / request id | **Implemented** |
| Plugin TypeScript contract + Node SQL/Redis factories | **Implemented (stubs)** |
| Python SQL/Redis plugins | **Not present** |
| Plugin observe on the request path | Stubbed / not wired |
| Snapshot / restore baselines | Stubbed |
| SDK → control plane step upload | Stubbed |
| Verify-live diff + run reporting APIs | Stubbed (seeded demo runs in UI only) |
| Persist cases / baselines / runs | Stubbed (memory map in CP) |
| Approve / re-record APIs | Not present (UI staging only) |
| Published packages | Not yet |

## Design notes

- Capture is at the **process boundary** (SDK in the backend). No DOM/UI step recording in V1.
- Prefer a **dedicated** SQL schema/DB and Redis DB or key prefix for sandbox traffic.
- Diff scope (when built) is touched rows/keys plus optional watch lists.
- Product direction is **verify-live** against real sandbox state, not “mock the DB and assert fixtures.”
