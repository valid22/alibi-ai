# alibi-sdk (Python)

FastAPI middleware for Alibi.AI — **record** and **verify-live** with PostgreSQL + Redis plugins.

```python
import os
from fastapi import FastAPI
from alibi_sdk import alibi, create_postgres_plugin, create_redis_plugin

alibi.init(
    project="demo-coffee",
    plugins=[
        create_postgres_plugin(connection_string=os.environ["DATABASE_URL"]),
        create_redis_plugin(url=os.environ["REDIS_URL"], db=1, prefix="alibi:"),
    ],
    control_plane_url=os.environ.get("ALIBI_CONTROL_PLANE_URL"),
)

app = FastAPI()
app.middleware("http")(alibi.middleware)
```

## Modes

| `ALIBI_MODE` | Behavior |
|--------------|----------|
| `off` (default) | No-op |
| `record` | Observe plugins; `POST /api/sessions/:id/steps` when `ALIBI_SESSION_ID` / `x-alibi-session-id` set |
| `verify` | Restore baseline once per run; diff vs case steps; `POST /api/runs/:id/steps` |

Sandbox traffic must send `x-alibi-sandbox: 1` (**fail-closed** → 403 if missing). Per-request `x-alibi-mode: verify|record` overrides process mode for sandbox calls (used by control-plane verify-live).

Demo actors: start Record as Junnu with `x-alibi-api-key: junnu-key-demo` and `{"recorder":"junnu"}`; Laddu uses `laddu-key-demo` / `"laddu"` for a second sandbox or to verify Junnu’s saved case.

## Plugins

Use the wrapped clients so observations attach to the request span:

- `postgres.execute` / `postgres.fetch` / `postgres.fetchrow`
- `redis.get` / `redis.set` / `redis.delete` / `hset` / `hgetall` / `xadd` / `xread` / `xrange`
- `create_sqlalchemy_plugin(engine)` — SQLAlchemy 2.x event listeners + `search_path` pin; mutations/reads buffer until outermost commit (discarded on rollback; autocommit still immediate)

Isolation modes 1–6: schema/prefix, dedicated DB, warm pool (default), docker session, k8s Job/Pod, branchable DB. Bindings pin SQL connection + Redis prefix; pools are connection-pinned per sandbox.

## Install

```bash
pip install -e "python/alibi_sdk[dev]"        # tests + plugins + sqlalchemy
pip install -e "python/alibi_sdk[plugins]"    # asyncpg + redis + sqlalchemy
pip install -e "python/alibi_sdk[sqlalchemy]" # sqlalchemy only
```

Full guide: [docs/sdk-guide.md](../../docs/sdk-guide.md) · [FAQ](../../docs/faq.md) · [use cases](../../docs/use-cases.md).
