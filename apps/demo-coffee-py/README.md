# Demo coffee shop (Python / FastAPI) — Corner Cup

Primary demo for Alibi record → verify-live (why mocks alone fail on multi-store checkout):

- **Website:** `GET /` serves **Corner Cup** (`app/static/`) — menu, place order, pay
- Junnu’s journey: `GET /menu` → `POST /orders` → `POST /orders/:id/pay` (fail-closed without sandbox headers)
- Shop JS reads `sessionId` / `sandboxId` from query or `localStorage` and stamps headers on `fetch`
- **Postgres** sandbox schema (`alibi_sandbox`) — `menu_items`, `orders`, `payments`
- **Redis** sandbox DB/prefix — menu cache + order status keys + id sequences
- Alibi SDK middleware (`ALIBI_MODE=off|record|verify`) with `public_paths=("/", "/static")`
- Smoke: `./scripts/smoke_record_verify.sh` (Junnu); concurrent: `./scripts/smoke_junnu_laddu_sandboxes.sh`

Why this beats mocks alone: [docs/use-cases.md](../../docs/use-cases.md).

Getting Started: Compose up → control plane **Record → Start** opens Corner Cup with the active sandbox. Menu auto-seeds into that sandbox on first `GET /menu` (no manual `/admin/seed`).

## Local (without Docker)

Requires Postgres + Redis matching `.env.example`, and a running control plane.

```bash
# from repo root
pip install -e "python/alibi_sdk[dev]"
pip install -r apps/demo-coffee-py/requirements.txt

export DATABASE_URL=postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox
export REDIS_URL=redis://127.0.0.1:6379/1
export ALIBI_CONTROL_PLANE_URL=http://127.0.0.1:4100
export ALIBI_MODE=record

uvicorn app.main:app --app-dir apps/demo-coffee-py --reload --port 4200
```

## Docker Compose

From repo root:

```bash
docker compose up --build
```

See root `README.md` / `docs/developer-quickstart.md` for the full record → verify path.
