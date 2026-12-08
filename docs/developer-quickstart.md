# Developer quickstart

> [Docs index](./README.md) · [SDK guide](./sdk-guide.md) · [Use cases](./use-cases.md) · [Architecture](./architecture-mvp.md)

Shortest path: **Docker Compose** (Python demo + Postgres + Redis + control plane).

## Prerequisites

**Compose (Option A)** requires Docker installed and running.

Without that, Compose will not start — use **Option B** instead.

**Option B** requires Node 20+ / pnpm 9+, Python 3.10+, Postgres 16, and Redis 7.

You do **not** need a host `pnpm build` before Compose — the control-plane image builds and runs from `/app`, while `.:/repo` is only for isolation mode 4 sandbox compose.

Isolation mode extras:

| Mode | Requirement |
|------|-------------|
| 4 (`docker_session`) | Docker socket + Compose plugin in the CP image, and `ALIBI_HOST_REPO_DIR=$(pwd) docker compose up` so sandbox bind mounts resolve on the host |
| 5 (`k8s_job`) real provision | `kubectl` + a cluster (see `k8s/sandbox/README.md`); without them CP returns a logical binding unless `ALIBI_K8S_FAIL_CLOSED=1` |
| 6 (`branch_db`) local TEMPLATE | `psql` in the CP image (Compose image includes it); prefer a frozen template via `ALIBI_BRANCH_TEMPLATE_DB`. Neon needs API creds |

## Option A — Docker Compose (recommended)

### 1. Clone and start

```bash
git clone https://github.com/valid22/alibi-ai.git
cd alibi-ai
docker compose up --build
```

| Service | URL |
|---------|-----|
| Control plane | http://127.0.0.1:4100 |
| **Corner Cup** coffee shop website | http://127.0.0.1:4200/ |
| Coffee API (fail-closed) | `/menu`, `/orders`, `/orders/:id/pay` on :4200 |
| Express demo API (optional) | `docker compose --profile node up` → :4201 |

Sandbox defaults:

- Postgres DB `alibi_sandbox`, schema `alibi_sandbox`
- Redis DB index `1`, key prefix `alibi:`
- Traffic marker header `x-alibi-sandbox: 1`

### 2. Record → verify smoke (as Junnu)

```bash
./scripts/smoke_record_verify.sh
```

Numbered what it does:

1. Seeds the shared schema + captures a **baseline** (SQL tables + Redis keys) into the control plane.
2. Starts **Junnu’s** Record session (warm-pool checkout; `x-alibi-api-key: junnu-key-demo`, `recorder: Junnu`).
3. Drives junnu’s checkout `/menu` → `/orders` → `/orders/:id/pay` with sandbox + session headers (first `/menu` auto-seeds that sandbox; SDK uploads steps with real mutations).
4. **Saves a case** from Junnu’s session (Laddu can see it afterward).
5. Runs `POST /api/projects/demo-coffee/verify-live` (replays with `x-alibi-mode: verify`; SDK restores baseline, diffs, reports the run).

### 3. Record from the Corner Cup website

1. Open http://127.0.0.1:4100 → **Record** → **As Junnu** → **Start**.
2. The UI opens **Corner Cup** at `http://127.0.0.1:4200/` with `sessionId` + `sandboxId` query params (also stored in `localStorage`). The shop’s `fetch` calls stamp `x-alibi-sandbox` / session / sandbox headers so the API stays fail-closed for bare browser hits without a session.
3. Today’s menu loads automatically — each Record sandbox auto-seeds `menu_items` on first `GET /menu` (no manual `/admin/seed`).
4. Place an order → **Pay now** → watch steps on the Record timeline → **Stop** → **Save as case**.

### 4. Inspect in the UI

Open http://127.0.0.1:4100 — Junnu’s case timeline, run diffs, approve queue.

UI tips (demo keys are seeded automatically):

- Top bar **As** selector defaults to **Junnu** (`junnu-key-demo`); switch to Laddu to verify Junnu’s saved case.
- On a case, **Run verify-live** posts to the API (target from `DEMO_TARGET_URL`, default `http://demo-coffee-py:4200` in Compose; browser shop URL is `DEMO_PUBLIC_URL` → `http://127.0.0.1:4200`).
- **Open Corner Cup** on Record reopens the shop if the Start popup was blocked.

### Extra smokes

```bash
./scripts/smoke_junnu_laddu_sandboxes.sh   # Junnu + Laddu concurrent sandboxes
./scripts/smoke_isolation_56.sh          # modes 5–6 (logical/local without cluster/Neon)
```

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

## Manual curl (Junnu records one step)

```bash
# Junnu starts a private Record session
SESSION=$(curl -s -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions \
  -H 'content-type: application/json' -H 'x-alibi-api-key: junnu-key-demo' \
  -d '{"recorder":"junnu","isolationMode":"warm_pool"}')
SID=$(echo "$SESSION" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")
SBX=$(echo "$SESSION" | python3 -c "import json,sys; print(json.load(sys.stdin).get('sandboxId') or '')")

# Drive the demo under Junnu’s sandbox
curl -si -H 'x-alibi-sandbox: 1' -H "x-alibi-session-id: $SID" \
  ${SBX:+-H "x-alibi-sandbox-id: $SBX"} \
  http://127.0.0.1:4200/menu

# Junnu can read his live session; Laddu with laddu-key-demo cannot while status=recording
curl -s -H 'x-alibi-api-key: junnu-key-demo' "http://127.0.0.1:4100/api/sessions/$SID"
```

Optional: start Laddu’s parallel session with `x-alibi-api-key: laddu-key-demo` and `{"recorder":"laddu"}` — expect a different `sandboxId`.

## Where data lives

| Data | Where |
|------|--------|
| Cases / baselines / runs / sessions | Control plane memory; set `ALIBI_DATA_DIR` to persist JSON across restarts |
| Demo menu / orders / payments | Postgres schema `alibi_sandbox` |
| Menu cache / order keys / id sequences | Redis DB 1, prefix `alibi:` |
| Baseline snapshots | Object-store dir (`ALIBI_OBJECT_STORE_DIR`) + baseline records |

## Next

- [Use cases](./use-cases.md) — why mocks alone fail on this demo
- [SDK guide](./sdk-guide.md) — FastAPI / Express integration
- [FAQ](./faq.md) — short answers
- [Architecture](./architecture-mvp.md) — product rules
