# alibi-sdk (Python)

FastAPI / Starlette middleware stub for [Alibi.AI](https://github.com/valid22/alibi-ai).

```python
from alibi_sdk import alibi
from fastapi import FastAPI

alibi.init(project="demo", plugins=[])
app = FastAPI()
app.middleware("http")(alibi.middleware)
```

`ALIBI_MODE=off|record|verify` (default `off`). Creates request spans and sets `x-alibi-span-id` in `record` / `verify`; does not upload steps or observe stores.

There are no Postgres/Redis plugin packages on the Python side yet (Node stubs live under `packages/plugin-sql` and `packages/plugin-redis` in the monorepo).

Install from the repo root:

```bash
pip install -e "python/alibi_sdk[dev]"
```

Full integration notes and stub matrix: [docs/sdk-guide.md](../../docs/sdk-guide.md).
