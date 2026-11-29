# Developer quickstart

> [Docs index](./README.md) · [SDK guide](./sdk-guide.md) · [Architecture](./architecture-mvp.md)

Shortest path to run Alibi locally. Based on [valid22/alibi-ai](https://github.com/valid22/alibi-ai).

## Prerequisites

- Node 20+ and [pnpm](https://pnpm.io) 9+
- Optional: Python 3.10+ for FastAPI SDK tests

You do **not** need Postgres or Redis for this walkthrough — demo coffee keeps menu/orders in memory, and the SQL/Redis plugins are stubs.

## 1. Clone and build

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
pnpm install
pnpm build
```

## 2. Start control plane + demo coffee

Two terminals:

```bash
# Terminal A — control plane (API + UI)
pnpm --filter @alibi/control-plane dev
# → http://127.0.0.1:4100
```

```bash
# Terminal B — sample target app
pnpm --filter @alibi/demo-coffee dev
# → http://127.0.0.1:4200
```

Smoke checks:

```bash
curl -s http://127.0.0.1:4100/api/health
curl -s http://127.0.0.1:4200/menu
```

## 3. Explore the control plane UI

Open http://127.0.0.1:4100. The seeded `demo-coffee` project includes cases, baselines, and sample runs.

| Route | What you see |
|-------|----------------|
| `/` (Cases) | Suites and cases for the demo project |
| `/cases/:id` | Step timeline with request/response, SQL/Redis tables, side-by-side diffs, field-pick, and staged approvals |
| `/record` | Start / Stop a record session; live step timeline |
| `/baseline` | Active and prior baseline versions (seeded metadata) |
| `/runs` | Seeded pass/fail verify-live results |

Approvals use a **floating queue** at the bottom of the page (stage → Confirm). They are stored in browser `sessionStorage` only — there is no approve API yet.

## 4. Record a step (works today)

The SDK middleware does **not** yet POST steps to the control plane. Append steps via the API (UI Start still creates the session).

```bash
SESSION=$(curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions \
  -H 'content-type: application/json' -d '{}')
echo "$SESSION"
SID=$(echo "$SESSION" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")

# Optional: hit the demo app (span header when ALIBI_MODE=record)
curl -si -H 'x-alibi-sandbox: 1' http://127.0.0.1:4200/menu | head -n 20

curl -s -X POST "http://127.0.0.1:4100/api/sessions/$SID/steps" \
  -H 'content-type: application/json' \
  -d '{"request":{"method":"GET","path":"/menu"},"response":{"status":200},"mutations":[],"reads":[]}'

curl -s "http://127.0.0.1:4100/api/sessions/$SID" | node -e "process.stdin.on('data',d=>{const j=JSON.parse(d); console.log(j.status, j.steps.length, j.steps[0]?.request)})"

curl -s -X POST "http://127.0.0.1:4100/api/sessions/$SID/stop"
```

Or: open `/record`, click **Start**, then POST a step with the session id from the UI status line / network response. The Record timeline polls and shows `GET /menu` within ~1s.

Exercise the SDK span path:

```bash
ALIBI_MODE=record pnpm --filter @alibi/demo-coffee dev
curl -si -H 'x-alibi-sandbox: 1' http://127.0.0.1:4200/menu
# Look for: x-alibi-span-id
```

That header proves middleware is active. It does **not** create a control-plane step by itself yet.

## 5. Where data lives

| Data | Where |
|------|--------|
| Projects, suites, cases, baselines, sessions, steps, runs | In-memory maps in `apps/control-plane/src/store/memory.ts` |
| Seeded project | `demo-coffee` (recreated on every control-plane start) |
| Demo menu / orders | In-memory in `apps/demo-coffee` (not Postgres) |
| UI approvals | Browser `sessionStorage` |
| Persistence across restarts | **None** — restarting the control plane clears everything |

`DATABASE_URL` / `REDIS_URL` in `.env.example` are for future plugin wiring.

## 6. Optional: Python SDK check

```bash
pip install -e "python/alibi_sdk[dev]"
pnpm test:python
```

## Next after this walkthrough

1. Wire SDK record path → `POST /api/sessions/:id/steps`.
2. Implement real `observe` / `snapshot` / `restore` in Node SQL + Redis plugins.
3. Persist the control-plane store; add verify-live + approve / re-record APIs.

See [sdk-guide.md](./sdk-guide.md) for Express / FastAPI integration and the implemented-vs-stubbed matrix.
