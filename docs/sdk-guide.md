# Alibi.AI SDK guide

> Docs index: [README.md](./README.md) · [Quickstart](./developer-quickstart.md) · [Architecture](./architecture-mvp.md)

Developer guide for integrating the Alibi SDK as it exists in [valid22/alibi-ai](https://github.com/valid22/alibi-ai) today. This describes **shipped code**, not the full MVP roadmap.

Alibi is a **living contract of API side effects**: the SDK sits in your backend process, scopes work to an inbound request span, and (when wired) records mutations + selective reads via plugins. It does **not** mock your database or replace your staging environment — you bring your own sandbox (BYO staging).

---

## What the SDK is

Packages:

| Package | Role |
|---------|------|
| `@alibi/sdk-node` | Express middleware (`alibi.init` + `alibi.middleware()`) |
| `alibi-sdk` (Python) | FastAPI / Starlette HTTP middleware |
| `@alibi/plugin-contract` | Plugin interface: `snapshot` · `observe` · `diff` · `restore` |
| `@alibi/plugin-sql` | PostgreSQL plugin **stub** (`createPostgresPlugin`) |
| `@alibi/plugin-redis` | Redis plugin **stub** (`createRedisPlugin`) |
| `@alibi/domain` | Shared TypeScript types (Project, Suite, Case, Step, Baseline, Run, …) |

Install today is monorepo-local (`pnpm` workspace / `pip install -e python/alibi_sdk`). There is no published npm/PyPI release yet.

---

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
| `off` (default) | Middleware is a no-op. Use in production or whenever you want zero Alibi overhead. |
| `record` | Creates a span for the request and sets response header `x-alibi-span-id`. Does **not** yet observe plugins or upload a step to the control plane. |
| `verify` | Same span header behavior when the request is marked as sandbox traffic. Does **not** yet restore baselines, diff, or report a run. |

Mode is read from the process environment on each request (`process.env.ALIBI_MODE` / `os.environ["ALIBI_MODE"]`). Invalid values fall back to `off`.

### Spans

When the middleware is active it builds a span context:

- `spanId` — new UUID; also returned as `x-alibi-span-id`
- `requestId` — from inbound `x-request-id`, or a new UUID
- `projectId` — from `alibi.init({ project })`
- `mode` — current `ALIBI_MODE`

One inbound API call is intended to be one **step**; plugins will attach observations to that span. That attachment is still TODO on the request path.

### Sandbox marker

Isolation is **mode flag + sandbox header** (tenant markers are planned, not implemented).

- Default header name: `x-alibi-sandbox`
- Configurable via `alibi.init({ sandboxHeader })` (Node) or `sandbox_header=` (Python)
- **Verify:** if the header is missing, middleware passes through without creating a span
- **Record (Node & Python today):** span is created even without the header (Node only gates verify on the marker; Python same). Prefer still sending the header so your traffic matches the intended isolation model.

The `.env.example` key `ALIBI_SANDBOX_HEADER` is documentation-only — SDKs do **not** read that env var yet; change the header via `init` options.

### Plugins

Contract (`@alibi/plugin-contract` / Python `Plugin`):

1. **`snapshot`** — capture a baseline slice for this data store  
2. **`observe`** — collect mutations + in-span reads for the current request  
3. **`diff`** — compare expected (case golden) vs actual observe result  
4. **`restore`** — reset sandbox state to a snapshot handle  

Reference factories:

```ts
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

createPostgresPlugin({ connectionString, schema }); // default schema: alibi_sandbox
createRedisPlugin({ url, prefix, db });             // defaults: prefix alibi:, db 1
```

**Stub reality:** constructors accept options and return objects that implement the interface, but `observe` returns empty mutations/reads, `snapshot` returns a fake `ref`, `diff` does JSON-equality on empty arrays, and `restore` is a no-op. No `pg` / Redis clients are opened. Demo coffee registers these plugins for shape only.

Alibi’s model is **observe real sandbox mutations** (SQL DML/DDL-in-span, Redis SET/DEL, …) and **selective reads issued in the span** — not a fake/mocked DB layer.

---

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
  // optional:
  // controlPlaneUrl: process.env.ALIBI_CONTROL_PLANE_URL,
  // sandboxHeader: "x-alibi-sandbox",
});

const app = express();
app.use(express.json());
app.use(alibi.middleware()); // after body parsers you need; before routes

app.get("/health", (_req, res) => {
  res.json({ ok: true, mode: alibi.getMode() });
});
```

Reference app: `apps/demo-coffee`.

From the monorepo, depend on workspace packages (`"@alibi/sdk-node": "workspace:*"`). Build packages with `pnpm build` so `dist/` exists.

---

## Integration: FastAPI (Python)

```python
from fastapi import FastAPI
from alibi_sdk import alibi, Plugin

alibi.init(
    project="my-service",
    plugins=[],  # or custom Plugin subclasses
    # control_plane_url=os.environ.get("ALIBI_CONTROL_PLANE_URL"),
    # sandbox_header="x-alibi-sandbox",
)

app = FastAPI()
app.middleware("http")(alibi.middleware)

@app.get("/ping")
def ping():
    return {"ok": True}
```

Install from the repo:

```bash
pip install -e "python/alibi_sdk[dev]"
```

Python ships a minimal `Plugin` dataclass with the same four methods as no-ops / empty results. There are no Postgres/Redis plugin packages on the Python side yet.

---

## Environment variables

| Variable | Used by | Purpose |
|----------|---------|---------|
| `ALIBI_MODE` | Both SDKs | `off` \| `record` \| `verify` (default `off`) |
| `ALIBI_CONTROL_PLANE_URL` | Both SDKs at `init` | Default for `controlPlaneUrl` / `control_plane_url`. **Not used for HTTP calls yet.** |
| `ALIBI_PROJECT_ID` | `demo-coffee` only | Passed into `alibi.init({ project })` |
| `ALIBI_CP_PORT` / `ALIBI_CP_HOST` | Control plane | Listen address (default `127.0.0.1:4100`) |
| `DEMO_PORT` | Demo coffee | Listen port (default `4200`) |
| `DATABASE_URL` / `REDIS_URL` | Demo → plugin options | Stored on stub plugins; no live connections |

---

## Control plane (sibling, not the SDK)

The SDK is meant to talk to the control plane for recorded steps and verify runs. **That upload/report path is not implemented.**

What works in `apps/control-plane` today:

- In-memory store (lost on process restart)
- Seeded project `demo-coffee` + a `checkout` suite
- Record session API: start → append steps → stop
- Minimal Record UI at `/` (Start / Stop + step timeline poll)

Useful routes:

```
POST /api/projects/:id/sessions
POST /api/sessions/:id/steps
POST /api/sessions/:id/stop
GET  /api/sessions/:id
```

Until the SDK posts steps automatically, append steps with HTTP (see [developer-quickstart.md](./developer-quickstart.md)).

---

## Implemented vs stubbed

| Capability | Status |
|------------|--------|
| `alibi.init` + Express / FastAPI middleware | **Implemented** |
| Modes `off` \| `record` \| `verify` | **Implemented** (mode switching + span header only) |
| Sandbox header gating (verify) | **Implemented** |
| `x-alibi-span-id` / request id | **Implemented** |
| Plugin TypeScript contract + SQL/Redis factories | **Implemented (stubs)** |
| Plugin observe on the request path | Stubbed / not wired |
| Snapshot / restore baselines | Stubbed |
| SDK → control plane step upload | Stubbed (TODO in middleware) |
| Verify-live diff + run reporting | Stubbed |
| Persist cases / baselines / runs | Stubbed (memory map in CP) |
| Approve / re-record APIs | Not present |
| Published packages | Not yet |

---

## Design notes (so integrations stay aligned)

- Capture is at the **process boundary** (SDK in the backend). The browser only drives the app; Alibi does not record DOM/UI steps in V1.
- Prefer a **dedicated** SQL schema/DB and Redis DB or key prefix for sandbox traffic.
- Diff scope (when built) is touched rows/keys plus optional watch lists — not a full-DB dump every time.
- Product direction is **verify-live** against real sandbox state, not “mock the DB and assert fixtures.”
