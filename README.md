# Alibi.AI

**Living contracts of API side effects.**

Alibi records ordered inbound API calls plus all in-span state mutations and selective reads (SQL, Redis, later plugins), then **verify-live** against that contract. Failures surface cross-team drift; resolve by **approve**, **re-record**, or **fix**.

Not a Postman clone. Backend capture only. Open source; BYO staging.

## Thesis (verify-live)

1. Install the SDK in your backend (`ALIBI_MODE=off|record|verify`).
2. **Record** a journey against a sandbox (dedicated SQL schema/DB + Redis DB/prefix) pinned to a versioned **Baseline**.
3. **Verify-live** replays traffic expectations and diffs touched rows/keys (plus optional watch lists), ignoring volatiles you mark.
4. On fail: approve the new golden, re-record the path, suppress a field, or fix the code.

V1 is verify-live only — no UI/DOM step recording, no hosted envs.

## Monorepo layout

```
packages/domain            Shared types: Project, Suite, Case, Step, Baseline, Run
packages/plugin-contract   Plugin ops: snapshot · observe · diff · restore
packages/plugin-sql        PostgreSQL plugin stub
packages/plugin-redis      Redis plugin stub
packages/sdk-node          Express middleware (off|record|verify)
apps/control-plane         API + timeline-first Record UI shell
apps/demo-coffee           Sample coffee-shop API
python/alibi_sdk           FastAPI middleware + pytest
```

## Quickstart sketch

```bash
pnpm install
pnpm build
pnpm --filter @alibi/control-plane dev   # http://127.0.0.1:4100
pnpm --filter @alibi/demo-coffee dev     # http://127.0.0.1:4200
```

### Node / Express (3 lines)

```ts
import { alibi } from "@alibi/sdk-node";
alibi.init({ project: "demo-coffee", plugins: [/* sql(), redis() */] });
app.use(alibi.middleware());
```

### Python / FastAPI

```python
from alibi_sdk import alibi
alibi.init(project="demo-coffee", plugins=[])
app.middleware("http")(alibi.middleware)
```

Set `ALIBI_MODE=record` and send `x-alibi-sandbox: 1` while driving the demo; open the control plane Record UI for the step timeline.

```bash
# Python SDK tests
pip install -e "python/alibi_sdk[dev]"
pnpm test:python
```

## Status / TODOs

This scaffold resolves as packages but is **skeletal**:

- [ ] Real SQL / Redis observe + snapshot / restore
- [ ] SDK → control plane step upload (record path)
- [ ] Verify-live + diff + approve / re-record
- [ ] Persisted case / baseline / run store
- [ ] UI beyond the Record timeline shell

## License

MIT
