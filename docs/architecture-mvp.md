# Alibi.AI — Architecture & MVP Plan

Locked decisions from product discussion (2026-11-28).

## Product thesis

Alibi.AI is a **living contract of API side effects**: record ordered inbound API calls plus all in-span state mutations and selective reads (SQL, Redis, later plugins), then verify against that contract. Failures surface cross-team drift; resolve by **approve**, **re-record**, or **fix**.

Not a Postman clone. Backend capture only. Open source; BYO staging.

## Locked decisions

| Topic | Decision |
|--------|----------|
| Capture | Process boundary (SDK in backend); browser only drives the app |
| Step model | One inbound API = one step; plugins attach via request/trace span |
| Isolation | Mode flag + sandbox marker; **multi-recorder** = one sandbox session per Record (Alice ≠ Bob) |
| Isolation modes | **(1)** schema + Redis prefix · **(2)** dedicated DB + Redis DB · **(3)** warm sandbox pool · **(4)** per-session Docker · roadmap **(5)** k8s Job/Pod · **(6)** branch DBs |
| Default mode | **(3) warm pool** — checkout a pre-warmed (1) or (2) sandbox on Record Start |
| Ship now | Modes **1, 2, 3, and 4** (SDK + control plane must support all four; nothing “optional”) |
| Later | Modes **5** (k8s) and **6** (branchable Postgres + Redis prefix) |
| Data plane | Explicit versioned **Baseline** snapshots; reset-to-baseline (not shared human staging) |
| Reset | Prefer restore snapshot into checked-out sandbox; mode 4 spins/recycles per-session containers |
| Mutations | All state-changing ops (insert/update/delete/truncate/DDL-in-span, Redis SET/DEL/…) |
| Reads | Only queries issued in the span |
| Diff scope | Touched rows/keys + optional watch lists |
| Assertions | Editable; ignore volatiles; pin business fields |
| Verify | V1 = verify-live only |
| UI recording | No UI/DOM step recording in V1 |
| Hosting | Users point SDK at their staging/sandbox; optional compose template later |
| Repo | GitHub |

## Domain model

```
Workspace
  └── Project          # one integrated product with SDK installed
        ├── Baseline[]   # versioned SQL+Redis snapshots; one active
        ├── Suite[]      # journey/domain (checkout, auth)
        │     └── Case[] # recorded path; pins baseline version
        │           └── Step[]  # inbound API + span side effects + asserts
        └── Run[]        # execution of case/suite; pass/fail + diffs
```

**Case resolution on failure:** approve (update golden) · re-record (new path) · suppress field · fix code.

**Case metadata:** name, suite, tags, owner, case version, baseline version, schema fingerprint.

## Architecture (V1)

```
┌─────────────────────────────────────────────────────────┐
│  Alibi Control Plane (app)                              │
│  UI · case store · baselines · runs · approve/re-record │
└──────────────────────────┬──────────────────────────────┘
                           │ API
┌──────────────────────────▼──────────────────────────────┐
│  Target app (BYO staging) + Alibi SDK                   │
│  middleware (record|verify|off) · span/request id       │
│  plugins: sql() · redis()  → mutations + span reads     │
└─────────────────────────────────────────────────────────┘
         │                         │
    sandbox SQL               sandbox Redis
    (baseline restore)        (prefix / DB index)
```

### SDK

- `alibi.init({ project, plugins })` — few lines to adopt.
- Env mode: `ALIBI_MODE=off|record|verify` (default off = zero overhead path).
- Sandbox traffic marker (header and/or tenant).
- Framework middleware first: Express and FastAPI.
- Plugin contract: `snapshot` · `observe` (mutations + reads) · `diff` · `restore` (baseline).

### Control plane

Surfaces (one job each):

1. Projects / Suites — organize
2. Baseline — active version, capture, reset
3. Record — Start → Record/Stop; live step timeline
4. Case detail — steps, asserts, ignore rules, approve / re-record
5. Runs — step-level pass/fail diffs

Primary visual: **step timeline**, not a metrics dashboard.

## MVP scope

**In**

- Monorepo on GitHub (app + SDK packages + SQL/Redis plugins)
- Control plane: projects, suites, cases, baselines, record session, runs
- SDK: Node (Express) + Python (FastAPI) stubs with shared concepts
- Plugins: PostgreSQL + Redis
- Baseline capture / activate / restore
- Record → save case → verify-live → fail with diff → approve or re-record
- Basic ignore rules (timestamps, ids)
- Demo “coffee shop” sample app for the happy path

**Out (later) / partial**

- ~~Hosted/provisioned envs~~ — API + compose template + UI hooks shipped; managed cloud deferred
- ~~UI/browser step recording~~ — control-plane Browser drive + `/recorder.js` into cases; Playwright verify replay deferred
- ~~Kafka/S3/queue plugins~~ — observe/snapshot/restore shipped (in-memory defaults); real broker/AWS adapters deferred
- Contract-only verify mode
- Auto suite dependency graph
- Multi-framework auto-instrumentation beyond Express/FastAPI

## Suggested build order

1. Domain types + case/baseline/run store schema
2. Plugin contract + SQL + Redis reference plugins
3. SDK middleware (record path) + sample coffee API
4. Control plane API + Record/Stop session
5. Verify-live + diff + approve/re-record
6. Minimal UI (timeline-first)
7. Docs: 3-line SDK quickstart + baseline ops

## Production foundations (shipped)

| Area | Status |
|------|--------|
| Auth & tenancy | API keys; live Record private to recorder; cases/runs shared after save; approve audit |
| Sandbox safety | Fail-closed header; connection pin (schema/DB/prefix) |
| Baselines | Object-store refs + checksums + schema fingerprints + rebase/migrate hooks |
| CI | Immediate verify-live (default Action) + queued batch; junit/SARIF |
| Observability | Spans/metrics + secret redaction |
| App coverage | SQLAlchemy plugin; Redis hashes/streams |
| Policy | Retention, PII scrub, approve roles, env promotion |
| Resilience | Pool orphan reaper, offline CP queue, CP/pool backoff + idempotent stop/release |
| Isolation 5–6 | Roadmap (k8s Job/Pod, branchable DBs) |

## Open for implementation (non-blocking)

- Exact case JSON schema versioning
- S3-compatible object-store adapter (FS backend ships now)
- OIDC alongside API keys
