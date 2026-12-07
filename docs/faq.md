# Alibi.AI FAQ

> [Docs index](./README.md) · [Use cases](./use-cases.md) · [SDK guide](./sdk-guide.md) · [llms.txt](../llms.txt)

## Product

### What is Alibi.AI?

Alibi is an open-source toolkit for **living contracts of API side effects**. An SDK in your backend records inbound API steps plus in-span SQL/Redis (and optional Kafka/S3/queue) mutations and selective reads. **Verify-live** restores a versioned baseline, replays against real sandbox stores, and diffs touched state. Failures resolve with approve, re-record, or fix.

### How is Alibi different from Postman?

Postman (and similar clients) prove request → response. Alibi proves **what your service did to SQL/Redis** for each step, on a restored baseline. You can still use Postman for exploratory calls; Alibi is the regression contract for side effects.

### How is Alibi different from Pact?

Pact verifies **consumer–provider message shapes**. Alibi verifies **provider side-effect contracts** (mutations/reads). Many teams use both: Pact for API compatibility, Alibi for store effects.

### How is Alibi different from Keploy / Tusk Drift / Speedscale?

Those tools often **record dependency I/O and mock it on replay** (fast, side-effect-free). Alibi **restores a baseline and verifies live** against real sandbox Postgres/Redis so mutation drift cannot hide behind mocks.

### Is Alibi a browser recorder like Playwright?

No for the core contract. Backend SDK capture is the source of truth. Optional [browser recording](./browser-recording.md) can author UI actions into a case timeline; verify-live still gates on SDK side-effect diffs (Playwright replay of those UI steps is deferred).

---

## Workflow

### What is the happy path?

1. Capture/activate a **baseline**.
2. **Junnu records** a session (sandbox checkout).
3. Drive the **Corner Cup** website (or API / browser assist) under that sandbox.
4. **Save case** (now visible to Laddu).
5. **Verify-live** on PR or locally (Junnu or Laddu).
6. On fail: **approve**, **re-record**, or **fix**.

### What is verify-live?

Re-execute a case against the target app with `x-alibi-mode: verify` after restoring the pinned baseline into the sandbox. The SDK diffs observed mutations/reads vs the case and reports the run to the control plane. Example: Laddu verifies Junnu’s saved latte case.

### Are live Record sessions shared?

No. Live Record/Verify sessions are **private to the recorder** (Laddu cannot open Junnu’s live session). After save, **cases and runs are project-shared**.

### Do Junnu and Laddu share a sandbox?

No. Multi-recorder = one sandbox session per Record (`sandboxId`). Junnu’s latte and Laddu’s espresso check out different slots. Modes 1–6 isolate schema/DB/containers/branches as configured.

---

## Technical

### Which languages/frameworks?

- **Python:** FastAPI middleware + plugins (`python/alibi_sdk`) — primary reference.
- **Node:** Express middleware (`@alibi/sdk-node`) + SQL/Redis/Kafka/S3/queue plugins — parity for the record/verify path.

### Which stores are supported?

PostgreSQL and Redis are first-class (including Redis hashes/streams; Python SQLAlchemy plugin). Kafka, S3, and generic queue plugins ship with in-memory defaults and hooks for real adapters.

### What are isolation modes 1–6?

| # | Key | Summary |
|---|-----|---------|
| 1 | `schema_prefix` | SQL schema + Redis prefix |
| 2 | `dedicated_db` | Dedicated DB + Redis DB |
| 3 | `warm_pool` | **Default** — checkout pre-warmed (1)/(2) |
| 4 | `docker_session` | Per-session Compose |
| 5 | `k8s_job` | Per-session k8s Pod |
| 6 | `branch_db` | Branchable Postgres + Redis prefix |

### Is production traffic recorded?

Default `ALIBI_MODE=off` is a no-op. Record/verify are fail-closed: sandbox header required unless you explicitly disable that.

### How does CI work?

Immediate verify-live on PR by default; optional queued batch workflow. Artifacts include junit and SARIF. See `.github/workflows/verify-live.yml` and `verify-queued.yml`.

### Where do I put ignore rules for timestamps/ids?

Case assertions support ignore/suppress for volatiles (timestamps, generated ids). Prefer pinning business fields. See control-plane case UI and approve flow.

---

## Adoption

### Do I need hosted Alibi cloud?

No. **BYO staging** is the default. Optional [hosted environments](./hosted-environments.md) register compose/managed/byo slots; managed cloud provisioner is deferred.

### Is there a published package on PyPI/npm?

Not yet. Install from the monorepo (`pip install -e python/alibi_sdk[plugins]`, `pnpm` workspace).

### Where should an LLM look first?

1. Root [llms.txt](../llms.txt) or [docs/llms.md](./llms.md)
2. This FAQ
3. [use-cases.md](./use-cases.md) and [competitive-landscape.md](./competitive-landscape.md)
4. [sdk-guide.md](./sdk-guide.md) for APIs and env vars
