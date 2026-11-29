# Alibi.AI

[![CI](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Status](https://img.shields.io/badge/status-early%20alpha-orange.svg)](#status--roadmap)

**Living contracts of API side effects.**

Alibi records ordered inbound API calls together with in-span SQL/Redis mutations and selective reads, then **verify-live** against that contract on a restored baseline. Drift shows up as a failing run — resolve with **approve**, **re-record**, or **fix**.

Not a request/response client. Not mock-replay of your database. Backend SDK capture only; you bring your own staging sandbox.

## Why

HTTP assertions prove the response looked right. They miss whether the order row landed, the inventory key decremented, or the cache invalidation actually ran.

Alibi treats those side effects as the contract:

1. Pin a versioned **Baseline** (SQL + Redis snapshot).
2. **Record** a journey as ordered **Steps** (one inbound API = one step + span observations).
3. **Verify-live** after baseline restore — re-hit real sandbox stores and diff touched rows/keys.
4. On fail: approve the new golden, re-record the path, suppress a volatile field, or fix the code.

Closest record/replay tools often **mock stores away** for fast, side-effect-free tests. Alibi’s V1 path is the opposite: prove the real mutations still match.

→ Deeper positioning: [docs/competitive-landscape.md](./docs/competitive-landscape.md)

## Architecture

```mermaid
flowchart TB
  subgraph CP["Control plane"]
    UI["UI · cases · baselines · runs"]
    Store["Case / baseline / run store"]
  end

  subgraph Target["Your app + Alibi SDK"]
    MW["Middleware off | record | verify"]
    Plugins["Plugins: sql · redis"]
  end

  SQL[(Sandbox SQL)]
  Redis[(Sandbox Redis)]

  UI --- Store
  Store <-->|"API"| MW
  MW --> Plugins
  Plugins --> SQL
  Plugins --> Redis
```

```
Control plane  ──API──►  Target app + SDK (BYO staging)
                              │
                     sandbox SQL · sandbox Redis
                     (baseline restore / observe)
```

## Domain hierarchy

```
Workspace
  └── Project              # one product with the SDK installed
        ├── Baseline[]     # versioned SQL+Redis snapshots; one active
        ├── Suite[]        # journey / domain (checkout, auth, …)
        │     └── Case[]   # recorded path; pins a baseline version
        │           └── Step[]   # inbound API + span side effects + asserts
        └── Run[]          # execution of case/suite; pass/fail + diffs
```

| Concept | Role |
|---------|------|
| **Project** | Integrated backend with Alibi installed |
| **Suite** | Group of related cases (checkout, auth) |
| **Case** | One recorded path, pinned to a baseline version |
| **Step** | One inbound API call + mutations/reads in that span |
| **Baseline** | Versioned sandbox snapshot used for reset-before-verify |
| **Run** | Result of executing a case/suite with step-level diffs |

## Quickstart

Requires Node 20+ and [pnpm](https://pnpm.io) 9+. Postgres/Redis are **not** required for the scaffold demo (plugins are stubs; demo state is in-memory).

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
pnpm install
pnpm build
```

Two terminals:

```bash
# Control plane — API + Record UI
pnpm --filter @alibi/control-plane dev
# → http://127.0.0.1:4100

# Demo coffee-shop API (target app)
pnpm --filter @alibi/demo-coffee dev
# → http://127.0.0.1:4200
```

```bash
curl -s http://127.0.0.1:4100/api/health
curl -s http://127.0.0.1:4200/menu
```

Open the Record UI at http://127.0.0.1:4100. Today, steps are appended via the control-plane API (the SDK does not auto-upload yet). Full walkthrough: [docs/developer-quickstart.md](./docs/developer-quickstart.md).

Exercise the SDK span path:

```bash
ALIBI_MODE=record pnpm --filter @alibi/demo-coffee dev
curl -si -H 'x-alibi-sandbox: 1' http://127.0.0.1:4200/menu
# Look for: x-alibi-span-id
```

## SDK integration

Packages are monorepo-local today — no npm/PyPI publish yet. Build with `pnpm build` so `dist/` exists. Details and honesty matrix: [docs/sdk-guide.md](./docs/sdk-guide.md).

### Express (Node)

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
});

const app = express();
app.use(express.json());
app.use(alibi.middleware());
```

Workspace dependency: `"@alibi/sdk-node": "workspace:*"`.

**Stub note:** SQL/Redis plugins implement the plugin interface but do not open clients yet — `observe` returns empty, `snapshot`/`restore` are placeholders. Middleware creates spans and sets `x-alibi-span-id` in `record`/`verify`; it does not yet upload steps or run diffs.

### FastAPI (Python)

```bash
pip install -e "python/alibi_sdk[dev]"
```

```python
from fastapi import FastAPI
from alibi_sdk import alibi

alibi.init(project="my-service", plugins=[])

app = FastAPI()
app.middleware("http")(alibi.middleware)
```

Python ships middleware + a minimal `Plugin` base with no-op methods. There are no Postgres/Redis plugin packages on the Python side yet.

### Modes

| `ALIBI_MODE` | Behavior today |
|--------------|----------------|
| `off` (default) | No-op middleware — use in production |
| `record` | Creates a request span; sets `x-alibi-span-id` |
| `verify` | Same span behavior when `x-alibi-sandbox` is present |

## Repository layout

```
apps/
  control-plane/     API + timeline-first Record UI (in-memory store)
  demo-coffee/       Sample target app (Express)
packages/
  domain/            Shared types: Project, Suite, Case, Step, Baseline, Run
  plugin-contract/   Plugin ops: snapshot · observe · diff · restore
  plugin-sql/        PostgreSQL plugin stub
  plugin-redis/      Redis plugin stub
  sdk-node/          Express middleware
python/
  alibi_sdk/         FastAPI middleware + pytest
docs/                Architecture, SDK guide, quickstart, landscape
```

## Status / roadmap

**Early alpha.** The monorepo builds and CI runs; the happy-path shapes exist. Much of the verify-live loop is still stubbed.

| Works today | Not yet |
|-------------|---------|
| Monorepo build + typecheck + Python middleware tests | Real SQL/Redis observe, snapshot, restore |
| Express + FastAPI middleware (`off`/`record`/`verify`, span headers) | SDK → control plane step upload |
| Plugin contract + SQL/Redis factory stubs | Verify-live diff + run reporting |
| Control plane: in-memory projects/suites, record session API, Record UI shell | Persisted cases / baselines / runs |
| Demo coffee sample app | Approve / re-record APIs |
| | Published npm / PyPI packages |
| | Hosted envs, UI/DOM recording, extra plugins |

**Near-term build order:** domain store → real plugins → SDK record upload → verify-live + diff → approve/re-record → timeline UI polish.

See [docs/architecture-mvp.md](./docs/architecture-mvp.md) for locked product decisions and MVP boundaries.

## Documentation

| Doc | Contents |
|-----|----------|
| [docs/README.md](./docs/README.md) | Docs index |
| [Developer quickstart](./docs/developer-quickstart.md) | Clone → run → record a step |
| [SDK guide](./docs/sdk-guide.md) | Integration, modes, stub matrix |
| [Architecture & MVP](./docs/architecture-mvp.md) | Domain model, scope, build order |
| [Competitive landscape](./docs/competitive-landscape.md) | Verify-live vs mock-replay positioning |

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Issues and PRs welcome; keep changes accurate to what the code does today.

## License

[MIT](./LICENSE)
