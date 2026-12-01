# Demo coffee shop (Python / FastAPI)

Primary demo for Alibi record → verify-live (why mocks alone fail on multi-store checkout):

- Junnu’s journey: `GET /menu` → `POST /orders` → `POST /orders/:id/pay`
- **Postgres** sandbox schema (`alibi_sandbox`) — `menu_items`, `orders`, `payments`
- **Redis** sandbox DB/prefix — menu cache + order status keys + id sequences
- Alibi SDK middleware (`ALIBI_MODE=off|record|verify`)
- Smoke: `./scripts/smoke_record_verify.sh` (Junnu); concurrent: `./scripts/smoke_junnu_laddu_sandboxes.sh`

Why this beats mocks alone: [docs/use-cases.md](../../docs/use-cases.md).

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
