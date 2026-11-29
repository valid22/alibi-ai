# Alibi.AI — Competitive Landscape

> Docs index: [README.md](./README.md) · [Architecture](./architecture-mvp.md)

Research date: 2026-11-28 (America/Los_Angeles).

This page explains positioning only: Alibi’s white space is **verify-live mutation contracts** (baseline restore + live store diffs), not mock-replay of dependency I/O.

## Alibi thesis (locked)

SDK in existing backends → record ordered inbound API steps with **before/after SQL & Redis mutations** + selective in-span reads → **baseline snapshots / reset / verify-live** against that contract → on fail: **approve / re-record / fix**. Plugin store adapters. Open source. Better than Postman for **side-effect-aware** testing. Backend capture only (not browser/UI recording).

**Decisive question for every competitor:** Do they capture DB/Redis **mutations** tied to request spans and **verify-live** against those contracts (with baseline reset), or do they only mock dependency I/O / compare HTTP responses?

---

## Executive summary

| Tier | Products | Verdict |
|------|----------|---------|
| **Closest** | [Tusk Drift](https://docs.usetusk.ai/api-tests/overview), [Keploy](https://keploy.io/), [Speedscale / proxymock](https://speedscale.com/) | Same “SDK/proxy record inbound + DB/Redis/HTTP” shape; **replay mocks stores** instead of verify-live mutation contracts + baselines |
| **Adjacent (stateful)** | [Bitfab](https://docs.bitfab.ai/db-branching), [Tracetest](https://docs.tracetest.io/), [Testcontainers](https://testcontainers.com/) | Real DB involvement or span assertions, but not Alibi’s ordered mutation-contract + approve/re-record loop |
| **Category foil** | Postman / Insomnia / Hoppscotch, Pact, VCR, GoReplay, Diffy, Hoverfly / WireMock, ApprovalTests, Temporal | Cover request/response, stubs, traffic shadowing, or workflow history — **not** span-tied store mutation contracts |

**White space Alibi owns:** living **side-effect contracts** — ordered per-request SQL/Redis mutation + selective-read diffs, pinned to versioned baselines, verified live (not mocked away), with approve / re-record / fix as the resolution UX. Closest tools optimize for **fast, side-effect-free mock replay**; Alibi optimizes for **proving the real store effects still match**.

---

## Closest competitors

### Tusk Drift

- **Link:** https://docs.usetusk.ai/api-tests/overview · SDK https://github.com/Use-Tusk/drift-node-sdk
- **What:** In-process SDK records live inbound traffic plus outbound HTTP/gRPC, DB queries, Redis; CLI replays traces as tests; cloud classifies response diffs (approve/fix via AI).
- **Overlap:** Backend SDK; records API + SQL + Redis in one trace; record → replay → detect; regression UX close to approve/fix.
- **Differs:** Replay **mocks** outbound DB/Redis (idempotent, no live stores). Asserts primarily on **API output**, not before/after row/key mutation contracts. No Alibi-style baseline snapshot/reset/verify-live.
- **DB/Redis mutations tied to spans?** Captures query/command **I/O as mocks**, not mutation diffs verified against a live baseline.

### Keploy

- **Link:** https://keploy.io/ · https://github.com/keploy/keploy
- **What:** eBPF/proxy records inbound API as tests and outbound DB/queue/HTTP as mocks; `keploy test` replays with deps off.
- **Overlap:** Auto-generates API tests from traffic; records Postgres/MySQL/Mongo/Redis/etc. alongside requests; open source.
- **Differs:** Core model is **test + mocks**, not living mutation contracts. Replay avoids real DB. Limited “baseline → reset → verify-live side effects” workflow.
- **DB/Redis mutations tied to spans?** Records dependency **calls as mocks** under the request; does not verify live before/after state.

### Speedscale (Enterprise) + proxymock

- **Link:** https://speedscale.com/ · proxymock https://docs.speedscale.com/proxymock/
- **What:** Capture inbound/outbound traffic (HTTP, gRPC, Postgres, …); snapshot; replay against a SUT with outbound mocks; enterprise K8s operator + local CLI.
- **Overlap:** Traffic → regression suite; records DB protocol traffic; mocks deps for safe replay; response accuracy gates.
- **Differs:** Commercial / proprietary (proxymock free under eligibility). Infra/proxy oriented vs small SDK + plugin model. Mocks outbound Postgres by default rather than verifying mutations on a restored baseline.
- **DB/Redis mutations tied to spans?** Records DB **wire traffic** for mocking/observability; not approveable mutation contracts with baseline restore.

### Bitfab

- **Link:** https://docs.bitfab.ai/db-branching · https://docs.bitfab.ai/replay-mocking
- **What:** Trace/replay for functions/agents; optional **Postgres branching** so replay runs against DB state at capture time; child-span mocking.
- **Overlap:** Real DB on replay (branched snapshot); SDK capture; pairs mocking with stateful replay.
- **Differs:** Aimed at **agent/function** traces, not API suite + step contracts. Branches historical DB instant rather than recording editable mutation assertions. Not the approve/re-record product loop for API teams.
- **DB/Redis mutations tied to spans?** Pins **whole-DB time travel**, not per-request mutation/read contracts. Redis not the same first-class story.

---

## By category

### API clients (Postman / Insomnia / Hoppscotch)

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Postman** | https://www.postman.com/ | Collections, scripts, mocks, monitors, OpenAPI-linked checks | Manual/automated request → assert response | Client-side; no backend span capture; side effects only if you assert them by hand | No |
| **Insomnia** | https://insomnia.rest/ | OSS/commercial API client + design docs | Same | Same ceiling as Postman for store side effects | No |
| **Hoppscotch** | https://hoppscotch.io/ | OSS request client + Chai assertions | Same | Same | No |

**Positioning:** Alibi is explicitly *not* a Postman clone — Postman proves “response looked right,” not “SQL/Redis mutated as contracted.”

### Contract testing (Pact / schema)

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Pact** | https://docs.pact.io/ | Consumer-driven request/response (or message) contracts | Shared “contract” language; fail on drift | Pact docs: verification checks **response**, not provider side effects | No (by design) |
| **PactFlow / schema tools** | https://pactflow.io/ | Broker + provider contract / OAS checks | Compatibility gates in CI | Still message-shape focused | No |

### VCR / cassette libraries

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **VCR (Ruby)** | https://github.com/vcr/vcr | Record/replay HTTP to cassettes | Record → deterministic replay | Client-outbound HTTP only | No |
| **VCR.py / go-vcr / EasyVCR / Polly.js / OkReplay** | e.g. https://github.com/dnaeon/go-vcr | Language ports of the same idea | Same | Same | No |

### Traffic replay & shadow comparison

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **GoReplay** | https://goreplay.org/ | Capture live HTTP; replay to another env | Real traffic as workload | You own state isolation & assertions; response-centric | No |
| **Diffy (Twitter archive)** | https://github.com/twitter/diffy | Proxy; candidate vs dual known-good; noise filter | Regression via response diff | Archived; HTTP responses only; side effects unsafe unless isolated | No |
| **Opendiffy** | https://github.com/opendiffy/diffy | Maintained Diffy fork | Same | Source-available (CC BY-NC-ND), not OSS | No |
| **mroki** | https://github.com/pedrobarco/mroki | Mirror + JSON response diff | Shadow testing | Response-only | No |

### Service virtualization

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **WireMock** | https://wiremock.org/ | HTTP stub server; record/playback | Record dependencies | Virtualizes **dependencies**, doesn’t contract your service’s DB writes | No |
| **Hoverfly** | https://docs.hoverfly.io/ | Proxy capture/simulate; Diff mode vs real | Capture + drift detection for mocks | Same boundary: HTTP simulation | No |

### Containers & ephemeral DBs

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Testcontainers** | https://testcontainers.com/ | Real Postgres/Redis/etc. in tests | Live stores; isolation patterns (truncate/flush/tx rollback) | No traffic recording or mutation contracts; DIY assertions | No (infra only) |
| **Neon / branchable Postgres** (used by Bitfab et al.) | vendor docs | DB branches for isolated state | Enables baseline-like restore | Not an API contract product by itself | N/A |

### Snapshot / approval testing

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **ApprovalTests** | https://approvaltests.com/ | Approve golden files; review diffs | Approve / update golden UX | Author must serialize API and/or DB; no auto span capture | Only if you hand-snapshot state |
| **Insta / Verify / Jest snapshots** | https://insta.rs/ | Snapshot assertions | Same approve loop | Same | Same |
| **Fivetran Connector SDK regression** | https://fivetran.com/docs/connector-sdk/testing/regression-testing | Record `@action` I/O + warehouse.db + state.json; replay & diff | Record → compare DB-like artifacts | Connector-specific, not general API backends | Warehouse file diff, not request-span SQL/Redis |

### Observability-based testing

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Tracetest** | https://docs.tracetest.io/ · https://github.com/kubeshop/tracetest | Trigger request; assert on OTel spans (incl. DB span attrs, timing, async) | Side effects **visible as spans**; distributed checks | Asserts telemetry attributes, not before/after row/key diffs or baselines | Partial — DB **spans**, not mutation contracts |
| **OTel testkits** | e.g. Java `OpenTelemetryExtension` | Unit-assert exported spans | Span-shaped expectations | Instrumentation/unit scope | No store state |

### Workflow engines

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Temporal replay** | https://docs.temporal.io/develop/typescript/best-practices/testing-suite | Replay event histories for workflow determinism | Recorded history → replay → fail on drift | Workflow event log, not HTTP+SQL/Redis API contracts | No (unless activities hit DB outside this model) |

---

## Feature matrix (Alibi-critical axes)

| Product | Backend SDK / in-process | Records inbound API | Captures SQL/Redis I/O | **Mutation contract (before/after)** | **Baseline + reset** | **Verify-live** (real stores) | Mock deps on replay | Approve / re-record UX | OSS |
|---------|--------------------------|---------------------|------------------------|--------------------------------------|----------------------|-------------------------------|---------------------|------------------------|-----|
| **Alibi (target)** | Yes | Yes | Yes | **Yes** | **Yes** | **Yes (V1)** | Optional later | **Yes** | **Yes** |
| Tusk Drift | Yes | Yes | Yes (as mocks) | No | No | No (mocked) | Yes | Cloud AI approve/fix | SDK OSS; cloud commercial |
| Keploy | Proxy/eBPF | Yes | Yes (as mocks) | No | No | No (mocked) | Yes | Re-record / noise | Yes |
| Speedscale / proxymock | Proxy | Yes | Wire capture | No | Snapshot traffic, not store baseline | Optional live deps | Default mocks | Transforms / re-capture | Proprietary |
| Bitfab | Yes | Function/agent traces | Postgres branch | No (time-travel DB) | Branch = instant snapshot | Branched live Postgres | Child mocks | Trace-centric | Commercial |
| Tracetest | Via OTel | Trigger | Span attrs | No | No | Against live system | N/A | Edit specs | Core OSS |
| GoReplay / Diffy | Network | Capture/mirror | No | No | DIY | Against target env | DIY | DIY | GoReplay OSS; Diffy archived |
| Pact / VCR / WireMock | N/A / client / proxy | Consumer or outbound | No | No | No | N/A | Stubs/cassettes | Re-record | Yes |
| Postman et al. | No | Manual | No | No | No | Against whatever you hit | Mocks | Manual | Mixed |
| Testcontainers | No | No | N/A | DIY | DIY seed/reset | Yes | No | N/A | Yes |
| ApprovalTests | No | DIY | DIY | DIY snapshot | N/A | DIY | N/A | **Yes** | Yes |
| Temporal | Workflow SDK | History | N/A | Event history | N/A | Replay sandbox | Activities separate | Patch / version | SDKs OSS |

---

## White space (what Alibi uniquely owns)

1. **Side-effect contract as the artifact** — not HTTP cassette, not dependency mock tape, not response golden alone: ordered **mutations + selective reads** for SQL/Redis (plugin-extensible) keyed to the inbound step/span.
2. **Verify-live V1** — re-execute against **real** sandbox stores after **baseline restore**, and diff touched rows/keys (and optional watch lists). Closest products deliberately **eliminate** store side effects on replay.
3. **Baseline as a first-class product object** — versioned SQL+Redis snapshots pinned by case; reset semantics; schema fingerprint — vs “mock the DB away” or “branch whole Postgres at wall-clock T.”
4. **Failure resolution UX** — approve (update golden) · re-record · fix, aimed at cross-team drift on **state**, not only response JSON.
5. **Open-source SDK + plugins** in the app process (Express/Fastify/… + `sql()` / `redis()`), BYO staging — vs K8s operators, eBPF root, or closed enterprise traffic platforms.

**Risk to watch:** Tusk Drift and Keploy already own mindshare for “record API + DB/Redis automatically.” Alibi must lead with **verify-live mutation contracts + baselines**, or it reads as a slower mock-replay tool.

---

## Sources (primary)

- Tusk Drift overview & Node SDK docs/repo
- Keploy docs (record/replay, Universal Mocker)
- Speedscale traffic replay & proxymock docs
- Bitfab DB branching & replay mocking docs
- Pact “when to use” (side effects explicitly out of scope)
- GoReplay record/replay & shadow testing docs
- Twitter Diffy archive / Opendiffy
- WireMock service virtualization; Hoverfly Diff mode
- Testcontainers usage patterns
- ApprovalTests / Insta snapshot docs
- Tracetest docs & OTel demo blog
- Temporal replay testing docs
- Postman / Insomnia / Hoppscotch positioning materials
- Fivetran Connector SDK regression testing
