# Alibi.AI

[![CI](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/valid22/alibi-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Status](https://img.shields.io/badge/status-early%20alpha-orange.svg)](#status)

**Living contracts of API side effects.**

Alibi records ordered inbound API calls with in-span SQL/Redis mutations and selective reads, then **verify-live** against that contract on a restored baseline. Drift fails a run — resolve with **approve**, **re-record**, or **fix**.

Not a request/response client. Not mock-replay of your database. Backend SDK capture only; you bring your own staging sandbox.

→ Positioning vs mock-replay tools: [docs/competitive-landscape.md](./docs/competitive-landscape.md)

## Why

HTTP assertions prove the response looked right. They miss whether the order row landed, the inventory key decremented, or the cache invalidation ran.

Alibi treats those side effects as the contract:

1. Pin a versioned **Baseline** (SQL + Redis snapshot).
2. **Record** a journey as ordered **Steps** (one inbound API = one step + span observations).
3. **Verify-live** after baseline restore — re-hit real sandbox stores and diff touched rows/keys.
4. On fail: approve the new golden, re-record the path, suppress a volatile field, or fix the code.

## Architecture

```
Control plane (cases · baselines · record · runs)
        │ API
        ▼
Target app + Alibi SDK (BYO staging)
   middleware: off | record | verify
   plugins: sql · redis  →  sandbox SQL / Redis
```

Domain: `Workspace → Project → (Baseline[] · Suite → Case → Step[] · Run[])`.

## Quickstart

Requires Node 20+ and [pnpm](https://pnpm.io) 9+. Postgres/Redis are **not** required for the local demo (plugins are stubs; demo state is in-memory).

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
pnpm install
pnpm build
```

Two terminals:

```bash
pnpm --filter @alibi/control-plane dev   # http://127.0.0.1:4100
pnpm --filter @alibi/demo-coffee dev     # http://127.0.0.1:4200
```

Open the control plane at http://127.0.0.1:4100 — browse seeded cases, record sessions, baselines, and sample runs. Full walkthrough: [docs/developer-quickstart.md](./docs/developer-quickstart.md).

SDK install shapes (Express / FastAPI) and the stub matrix: [docs/sdk-guide.md](./docs/sdk-guide.md).

## Repository layout

```
apps/
  control-plane/     Case-first UI + API (in-memory store)
  demo-coffee/       Sample Express target app
packages/
  domain/            Shared types
  plugin-contract/   Plugin ops: snapshot · observe · diff · restore
  plugin-sql/        PostgreSQL plugin stub (Node)
  plugin-redis/      Redis plugin stub (Node)
  sdk-node/          Express middleware stub
python/
  alibi_sdk/         FastAPI middleware stub (no SQL/Redis plugins yet)
docs/                Architecture, SDK guide, quickstart, landscape
```

## Status

**Early alpha.** The monorepo builds and CI runs. Shapes exist; most of the verify-live data path is still stubbed.

| Works today | Not yet |
|-------------|---------|
| Monorepo build + typecheck + Python middleware tests | Real SQL/Redis observe, snapshot, restore |
| Express + FastAPI middleware (`off`/`record`/`verify`, span headers) | SDK → control plane step upload |
| Node plugin contract + SQL/Redis factory stubs | Python SQL/Redis plugins |
| Control plane: in-memory projects/suites/cases/baselines/runs; record session API | Persisted store; baseline capture/restore APIs |
| Case-first UI: Cases / Record / Baseline / Runs; field-pick diffs; floating approval queue (client-side) | Approve / re-record / verify-live backend APIs |
| Demo coffee sample app | Published npm / PyPI packages |
| | Hosted envs, UI/DOM recording, extra plugins |

Locked product decisions: [docs/architecture-mvp.md](./docs/architecture-mvp.md).

## Documentation

| Doc | Contents |
|-----|----------|
| [docs/README.md](./docs/README.md) | Docs index |
| [Developer quickstart](./docs/developer-quickstart.md) | Clone → run → explore UI / record a step |
| [SDK guide](./docs/sdk-guide.md) | Integration, modes, stub matrix |
| [Architecture & MVP](./docs/architecture-mvp.md) | Domain model, scope, build order |
| [Competitive landscape](./docs/competitive-landscape.md) | Verify-live vs mock-replay positioning |

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Issues and PRs welcome; keep docs accurate to what the code does today.

## License

[MIT](./LICENSE)
