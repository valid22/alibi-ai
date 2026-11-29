# Developer quickstart

> Docs index: [README.md](./README.md) · [SDK guide](./sdk-guide.md) · [Architecture](./architecture-mvp.md)

Shortest path to run Alibi locally and see a recorded step. Based on the scaffold in [valid22/alibi-ai](https://github.com/valid22/alibi-ai).

---

## Prerequisites

- Node 20+ and [pnpm](https://pnpm.io) 9+
- (Optional) Python 3.10+ if you want the FastAPI SDK tests

You do **not** need Postgres or Redis running for this walkthrough — demo coffee keeps menu/orders in memory, and the SQL/Redis plugins are stubs.

---

## 1. Clone and build

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
pnpm install
pnpm build
```

---

## 2. Start control plane + demo coffee

Two terminals:

```bash
# Terminal A — control plane (API + Record UI)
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

---

## 3. Record a step (works today)

**Important:** the SDK middleware does **not** yet POST steps to the control plane. Recording is done through the control plane API (or the UI’s session + a manual step POST).

### Option A — UI + curl

1. Open http://127.0.0.1:4100 and click **Start** (starts a session for project `demo-coffee`).
2. Copy the session id from the status line (or from the network response / API below).
3. Append a step:

```bash
# If you started via UI, get the session id from:
# GET /api/projects — then list isn’t enough; prefer Option B for a copy-pasteable id.

SESSION_ID=<paste-from-start-response>

curl -s -X POST "http://127.0.0.1:4100/api/sessions/$SESSION_ID/steps" \
  -H 'content-type: application/json' \
  -d '{
    "request": { "method": "GET", "path": "/menu" },
    "response": { "status": 200 },
    "mutations": [],
    "reads": []
  }'
```

4. The Record timeline on `/` should show `GET /menu` within ~1s (UI polls).

### Option B — all curl

```bash
SESSION=$(curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions \
  -H 'content-type: application/json' -d '{}')
echo "$SESSION"
SID=$(echo "$SESSION" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")

# Optional: hit the demo app (shows SDK span header when recording)
curl -si -H 'x-alibi-sandbox: 1' http://127.0.0.1:4200/menu | head -n 20

# Append the step to the control plane (this is what the timeline reads)
curl -s -X POST "http://127.0.0.1:4100/api/sessions/$SID/steps" \
  -H 'content-type: application/json' \
  -d '{"request":{"method":"GET","path":"/menu"},"response":{"status":200},"mutations":[],"reads":[]}'

curl -s "http://127.0.0.1:4100/api/sessions/$SID" | node -e "process.stdin.on('data',d=>{const j=JSON.parse(d); console.log(j.status, j.steps.length, j.steps[0]?.request)})"

curl -s -X POST "http://127.0.0.1:4100/api/sessions/$SID/stop"
```

To exercise the SDK span path on the demo:

```bash
ALIBI_MODE=record pnpm --filter @alibi/demo-coffee dev
curl -si -H 'x-alibi-sandbox: 1' http://127.0.0.1:4200/menu
# Look for: x-alibi-span-id: ...
```

That header proves middleware is active. It does **not** create a control-plane step by itself yet.

---

## 4. Where data lives

| Data | Where |
|------|--------|
| Projects, suites, sessions, steps, runs | **In-memory** maps inside the control-plane process (`apps/control-plane/src/store/memory.ts`) |
| Seeded project | `demo-coffee` (recreated on every CP start) |
| Demo menu / orders | In-memory in `apps/demo-coffee` (not Postgres) |
| Baselines / cases on disk | **Not implemented** |
| Persistence across restarts | **None** — restarting the control plane clears sessions and steps |

There is no database required for the scaffold. `DATABASE_URL` / `REDIS_URL` in `.env.example` are for future plugin wiring.

---

## 5. Optional: Python SDK check

```bash
pip install -e "python/alibi_sdk[dev]"
pnpm test:python
```

---

## Next after this walkthrough

1. Wire SDK record path → `POST /api/sessions/:id/steps` (automatic step upload).
2. Implement real `observe` / `snapshot` / `restore` in SQL + Redis plugins against a sandbox DB.
3. Persist the control-plane store; add verify-live + approve / re-record.

See [sdk-guide.md](./sdk-guide.md) for Express / FastAPI integration shapes and the implemented-vs-stubbed matrix.
