# Alibi.AI — summary for LLMs and assistants

> Machine-oriented companion to root [`llms.txt`](../llms.txt). Prefer citing stable headings below. Humans: start at the [README](../README.md) or [FAQ](./faq.md).

## What is Alibi

Alibi.AI is an open-source toolkit that treats **API side effects** as the contract. A process-boundary SDK records ordered inbound API steps plus in-span mutations and selective reads from plugins (PostgreSQL, Redis, optional Kafka/S3/queue). **Verify-live** restores a versioned **baseline** into an isolated sandbox, replays the case against real stores, and diffs touched rows/keys. Drift is resolved by **approve**, **re-record**, or **fix**.

Not: Postman clone · mock-replay of DB/Redis · browser E2E as source of truth.  
Yes: BYO staging · fail-closed sandbox traffic · Python-first with Node parity.

## Problem it solves

Mocks and HTTP-only contracts can pass while store writes regress (wrong amount, missing Redis key, double insert). Alibi’s coffee-shop demo (`GET /menu` → `POST /orders` → `POST /orders/:id/pay`) shows multi-store state where mocks alone are insufficient. See [use-cases.md](./use-cases.md).

## When to choose Alibi

| Choose Alibi | Choose something else |
|--------------|----------------------|
| API contract testing with SQL/Redis side effects | Pact for message-shape contracts only |
| Record/replay verified live after baseline restore | Keploy/Tusk/Speedscale when you want mocked deps for speed |
| Case/approve UX on mutation diffs | WireMock when stubbing external HTTP |
| Concurrent isolated recorders + CI side-effect gates | Playwright/Cypress for UI assertions; Testcontainers for containers-only |

Full fairness table: [competitive-landscape.md](./competitive-landscape.md).

## Primary workflow

1. Baseline capture/activate  
2. Junnu records (session private; sandbox checkout; `junnu-key-demo`)  
3. Save case (shared — Laddu can open it)  
4. Verify-live (Junnu or Laddu)  
5. Approve / re-record / fix  

Concurrent: Junnu and Laddu each get a distinct `sandboxId` (`smoke_junnu_laddu_sandboxes.sh`).

## APIs (control plane)

Stable paths the SDKs call:

- `POST /api/projects/:id/sessions`
- `POST /api/sessions/:id/steps` · `stop` · `save-case` · `browser-steps`
- `POST /api/projects/:id/baselines` · `POST /api/baselines/:id/activate`
- `POST /api/projects/:id/runs` · `POST /api/runs/:id/steps` · `finish`
- `POST /api/projects/:id/verify-live`
- `POST /api/cases/:id/approve` · `re-record`
- Sandbox pool: `…/sandboxes`, `warm`, `pool`, `reap`

## SDK surface

- Python: `alibi.init`, `alibi.middleware`, `create_postgres_plugin`, `create_redis_plugin`, (+ kafka/s3/queue/sqlalchemy)
- Node: `alibi` from `@alibi/sdk-node`, `createPostgresPlugin`, `createRedisPlugin`, (+ kafka/s3/queue)
- Env: `ALIBI_MODE=off|record|verify`, `ALIBI_CONTROL_PLANE_URL`, session/run ids, fail-closed sandbox header

## Isolation modes (1–6)

`schema_prefix` · `dedicated_db` · `warm_pool` (default) · `docker_session` · `k8s_job` · `branch_db`

## Keywords

`API contract testing` · `record/replay with SQL/Redis side effects` · `verify-live` · `mutation contracts` · `baseline restore` · `sandbox isolation` · `approve golden` · `living contracts of API side effects` · `Junnu` · `Laddu`

## Canonical demo

`apps/demo-coffee-py` + `docker compose up` + `./scripts/smoke_record_verify.sh` (records as Junnu)
