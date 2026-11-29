# Alibi.AI — Architecture & MVP Plan

> [Docs index](./README.md) · [SDK guide](./sdk-guide.md) · [Quickstart](./developer-quickstart.md)

Locked decisions from product discussion (2026-11-28). Implementation status belongs in the [SDK guide](./sdk-guide.md), not here.

## Product thesis

Alibi.AI is a **living contract of API side effects**: record ordered inbound API calls plus all in-span state mutations and selective reads (SQL, Redis, later plugins), then verify against that contract. Failures surface cross-team drift; resolve by **approve**, **re-record**, or **fix**.

Not a Postman clone. Backend capture only. Open source; BYO staging.

## Locked decisions

| Topic | Decision |
|--------|----------|
| Capture | Process boundary (SDK in backend); browser only drives the app |
| Step model | One inbound API = one step; plugins attach via request/trace span |
| Isolation | Mode flag + sandbox marker; dedicated SQL schema/DB + Redis DB/prefix |
| Data plane | Explicit versioned **Baseline** snapshots; reset-to-baseline (not shared human staging) |
| Reset | Prefer restore snapshot; spin new containers when isolation/deps change |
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
│  Alibi Control Plane                                    │
│  Cases · Baseline · Record · Runs · approve/re-record   │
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
- Node ships SQL/Redis plugin stubs; Python middleware exists without SQL/Redis plugin packages yet.

### Control plane

Surfaces (one job each):

1. **Cases** — browse suites/cases; case detail with step timeline, diffs, field-pick, staged approvals
2. **Baseline** — active version, history (capture / reset when implemented)
3. **Record** — Start → live steps → Stop
4. **Runs** — step-level pass/fail diffs

Primary visual: **case + step timeline** with mutation/read tables and visual diffs — not a metrics dashboard. Approvals stage into a floating queue before confirm (UI today; APIs later).

## MVP scope

**In**

- Monorepo on GitHub (app + SDK packages + SQL/Redis plugins)
- Control plane: projects, suites, cases, baselines, record session, runs
- SDK: Node (Express) + Python (FastAPI) with shared concepts
- Plugins: PostgreSQL + Redis (Node first)
- Baseline capture / activate / restore
- Record → save case → verify-live → fail with diff → approve or re-record
- Basic ignore rules (timestamps, ids)
- Demo “coffee shop” sample app for the happy path

**Out (later)**

- Hosted/provisioned envs
- UI/browser step recording
- Contract-only verify mode
- Kafka/S3/queue plugins
- Auto suite dependency graph
- Multi-framework auto-instrumentation beyond Express/FastAPI

## Suggested build order

1. ~~Domain types + case/baseline/run store schema~~ (types + in-memory store)
2. ~~Plugin contract + SQL + Redis reference plugins~~ (Node stubs)
3. ~~SDK middleware (record path) + sample coffee API~~ (spans only; no upload)
4. ~~Control plane API + Record session + case-first UI~~ (seeded data; UI diffs/approvals)
5. Real plugin observe / snapshot / restore
6. SDK step upload + verify-live + approve/re-record APIs
7. Persist control-plane store; polish ignore rules / baseline ops

## Open for implementation (non-blocking)

- Exact case JSON schema versioning
- Baseline storage backend (filesystem vs object store in OSS)
- Auth model for multi-user workspaces (single-user OK for first cut)
