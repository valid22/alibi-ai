# Developer quickstart

> [Docs index](./README.md) · [SDK guide](./sdk-guide.md) · [Architecture](./architecture-mvp.md)

Shortest path: **Docker Compose** (Python demo + Postgres + Redis + control plane).

## Prerequisites

- Docker + Docker Compose, **or**
- Node 20+ / pnpm 9+, Python 3.10+, Postgres 16, Redis 7

## Option A — Docker Compose (recommended)

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
docker compose up --build
```

| Service | URL |
|---------|-----|
| Control plane | http://127.0.0.1:4100 |
| Demo coffee (FastAPI) | http://127.0.0.1:4200 |

Sandbox isolation:

- Postgres DB `alibi_sandbox`, schema `alibi_sandbox`
- Redis DB index `1`, key prefix `alibi:`
- Traffic marker header `x-alibi-sandbox: 1`

### Record → verify smoke

```bash
./scripts/smoke_record_verify.sh
```

What it does:

1. Seeds menu + captures a baseline (SQL tables + Redis keys) into the control plane
2. Starts a record session
3. Drives `/menu` → `/orders` → `/orders/:id/pay` with the sandbox header (SDK uploads steps with real mutations)
4. Saves a case from the session
5. Runs `POST /api/projects/demo-coffee/verify-live` (replays steps with `x-alibi-mode: verify`; SDK restores baseline, diffs, reports the run)

Open http://127.0.0.1:4100 to inspect the new case and run in the UI.

## Option B — Local without Docker

```bash
pnpm install && pnpm build
pip install -e "python/alibi_sdk[dev]"
# Postgres + Redis matching .env.example; apply docker/postgres/init.sql

pnpm --filter @alibi/control-plane dev   # :4100

DATABASE_URL=postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox \
REDIS_URL=redis://127.0.0.1:6379/1 \
ALIBI_CONTROL_PLANE_URL=http://127.0.0.1:4100 \
ALIBI_MODE=record \
uvicorn app.main:app --app-dir apps/demo-coffee-py --port 4200
```

Then run `./scripts/smoke_record_verify.sh`.

## Manual curl (record one step)

```bash
SESSION=$(curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions -H 'content-type: application/json' -d '{}')
SID=$(echo "$SESSION" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")

curl -si -H 'x-alibi-sandbox: 1' -H "x-alibi-session-id: $SID" http://127.0.0.1:4200/menu
curl -s "http://127.0.0.1:4100/api/sessions/$SID"
```

## Where data lives

| Data | Where |
|------|--------|
| Cases / baselines / runs / sessions | Control plane memory; set `ALIBI_DATA_DIR` to persist JSON across restarts |
| Demo menu / orders / payments | Postgres schema `alibi_sandbox` |
| Menu cache / order keys / id sequences | Redis DB 1, prefix `alibi:` |
| Baseline snapshots | Inline JSON on baseline records (`snapshot.postgres` / `snapshot.redis`) |

## Next

- [SDK guide](./sdk-guide.md) for FastAPI / Express integration
- [Architecture](./architecture-mvp.md) for product rules
