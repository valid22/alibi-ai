# alibi-sdk (Python)

FastAPI middleware stub for Alibi.AI.

```python
from alibi_sdk import alibi
from fastapi import FastAPI

alibi.init(project="demo", plugins=[])
app = FastAPI()
app.middleware("http")(alibi.middleware)
```

`ALIBI_MODE=off|record|verify` (default `off`).
