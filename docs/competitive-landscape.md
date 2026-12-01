# Alibi.AI — Competitive landscape

> [Docs index](./README.md) · [Use cases](./use-cases.md) · [FAQ](./faq.md) · [Architecture](./architecture-mvp.md)

Research date: 2026-11-28 (America/Los_Angeles); docs refresh 2026-12-01.  
Alibi’s verify-live loop, baselines, and approve/re-record path **ship in this repo** (early alpha). This page is positioning, not a feature checklist for every competitor release.

Alibi’s white space is **verify-live mutation contracts** (baseline restore + live store diffs), not mock-replay of dependency I/O.

## Use X when / use Alibi when

No FUD — pick the right tool. Many teams combine them.

| Tool / family | Use **X** when… | Use **Alibi** when… |
|---------------|-----------------|---------------------|
| **Pact** / schema / OAS contracts | Consumer–provider **message shape** compatibility is the gate | You also need **SQL/Redis mutation** contracts on the provider |
| **WireMock / MockServer / Hoverfly** | You must stub **external HTTP** dependencies cheaply | You must prove **your** service’s writes to real sandbox stores |
| **VCR / Polly / go-vcr** (cassettes) | Outbound HTTP should replay offline and deterministically | Side effects live in **your** DB/Redis, not only in HTTP tapes |
| **Playwright / Cypress** | UI flows, screenshots, and browser assertions matter | Backend side-effect contracts are the CI gate (browser drive is optional authoring) |
| **Keploy / Tusk Drift / Speedscale** | You want record → **mock deps** → fast, side-effect-free replay | You want record → **baseline restore → verify-live** on real stores |
| **Testcontainers** | You need disposable real Postgres/Redis/etc. in unit/integration tests | You also need **recording**, mutation contracts, and approve/re-record UX |
| **ApprovalTests / Jest snapshots / Insta** | You already control the golden file serialization | You want **automatic span capture** of store mutations per inbound API |
| **Tracetest / OTel asserts** | You assert on telemetry attributes and async spans | You need before/after **row/key diffs** pinned to baselines |
| **GoReplay / Diffy** | Traffic mirroring / response shadowing across envs | You need editable side-effect contracts + sandbox isolation productized |
| **Bitfab** (DB branch + agent traces) | Function/agent traces with whole-DB time travel | API suite step contracts with per-request mutation assertions |

**Alibi’s edge:** live side-effect sandboxes + case/approve flow. Closest record/replay tools optimize for eliminating store side effects on replay; Alibi optimizes for proving they still match.

## Thesis

SDK in existing backends → record ordered inbound API steps with **before/after SQL & Redis mutations** + selective in-span reads → **baseline snapshots / reset / verify-live** → on fail: **approve / re-record / fix**. Plugin store adapters. Open source. Backend capture primary (optional browser authoring aid).

**Decisive question for every competitor:** Do they capture DB/Redis **mutations** tied to request spans and **verify-live** against those contracts (with baseline reset), or do they only mock dependency I/O / compare HTTP responses?

## Executive summary

| Tier | Products | Verdict |
|------|----------|---------|
| **Closest** | [Tusk Drift](https://docs.usetusk.ai/api-tests/overview), [Keploy](https://keploy.io/), [Speedscale / proxymock](https://speedscale.com/) | Same “SDK/proxy record inbound + DB/Redis/HTTP” shape; **replay mocks stores** instead of verify-live mutation contracts + baselines |
| **Adjacent (stateful)** | [Bitfab](https://docs.bitfab.ai/db-branching), [Tracetest](https://docs.tracetest.io/), [Testcontainers](https://testcontainers.com/) | Real DB involvement or span assertions, but not Alibi’s ordered mutation-contract + approve/re-record loop |
| **Category foil** | Postman / Insomnia / Hoppscotch, Pact, VCR, GoReplay, Diffy, Hoverfly / WireMock, Playwright/Cypress, ApprovalTests, Temporal | Cover request/response, stubs, UI E2E, traffic shadowing, or workflow history — **not** span-tied store mutation contracts |

**White space:** living **side-effect contracts** — ordered per-request SQL/Redis mutation + selective-read diffs, pinned to versioned baselines, verified live (not mocked away), with approve / re-record / fix as the resolution UX.

## Closest competitors

### Tusk Drift

- **Link:** https://docs.usetusk.ai/api-tests/overview · SDK https://github.com/Use-Tusk/drift-node-sdk
- **What:** In-process SDK records live inbound traffic plus outbound HTTP/gRPC, DB queries, Redis; CLI replays traces as tests; cloud classifies response diffs (approve/fix via AI).
- **Overlap:** Backend SDK; records API + SQL + Redis in one trace; record → replay → detect; regression UX close to approve/fix.
- **Differs:** Replay **mocks** outbound DB/Redis. Asserts primarily on **API output**, not before/after row/key mutation contracts. No Alibi-style baseline snapshot/reset/verify-live.
- **DB/Redis mutations tied to spans?** Captures query/command **I/O as mocks**, not mutation diffs verified against a live baseline.

### Keploy

- **Link:** https://keploy.io/ · https://github.com/keploy/keploy
- **What:** eBPF/proxy records inbound API as tests and outbound DB/queue/HTTP as mocks; `keploy test` replays with deps off.
- **Overlap:** Auto-generates API tests from traffic; records Postgres/MySQL/Mongo/Redis/etc. alongside requests; open source.
- **Differs:** Core model is **test + mocks**, not living mutation contracts. Replay avoids real DB.
- **DB/Redis mutations tied to spans?** Records dependency **calls as mocks** under the request; does not verify live before/after state.

### Speedscale (Enterprise) + proxymock

- **Link:** https://speedscale.com/ · proxymock https://docs.speedscale.com/proxymock/
- **What:** Capture inbound/outbound traffic (HTTP, gRPC, Postgres, …); snapshot; replay against a SUT with outbound mocks; enterprise K8s operator + local CLI.
- **Overlap:** Traffic → regression suite; records DB protocol traffic; mocks deps for safe replay.
- **Differs:** Commercial / proprietary (proxymock free under eligibility). Infra/proxy oriented vs small SDK + plugin model. Mocks outbound Postgres by default rather than verifying mutations on a restored baseline.
- **DB/Redis mutations tied to spans?** Records DB **wire traffic** for mocking/observability; not approveable mutation contracts with baseline restore.

### Bitfab

- **Link:** https://docs.bitfab.ai/db-branching · https://docs.bitfab.ai/replay-mocking
- **What:** Trace/replay for functions/agents; optional **Postgres branching** so replay runs against DB state at capture time; child-span mocking.
- **Overlap:** Real DB on replay (branched snapshot); SDK capture; pairs mocking with stateful replay.
- **Differs:** Aimed at **agent/function** traces, not API suite + step contracts. Branches historical DB instant rather than recording editable mutation assertions.
- **DB/Redis mutations tied to spans?** Pins **whole-DB time travel**, not per-request mutation/read contracts.

## By category

### API clients (Postman / Insomnia / Hoppscotch)

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Postman** | https://www.postman.com/ | Collections, scripts, mocks, monitors | Request → assert response | No backend span capture; side effects only if asserted by hand | No |
| **Insomnia** | https://insomnia.rest/ | OSS/commercial API client | Same | Same ceiling as Postman for store side effects | No |
| **Hoppscotch** | https://hoppscotch.io/ | OSS request client | Same | Same | No |

**Positioning:** Alibi is explicitly *not* a Postman clone — Postman proves “response looked right,” not “SQL/Redis mutated as contracted.”

### Contract testing (Pact / schema)

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Pact** | https://docs.pact.io/ | Consumer-driven request/response (or message) contracts | Shared “contract” language | Verification checks **response**, not provider side effects | No (by design) |
| **PactFlow / schema tools** | https://pactflow.io/ | Broker + provider contract / OAS checks | Compatibility gates in CI | Still message-shape focused | No |

### VCR / cassette libraries

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **VCR (Ruby)** | https://github.com/vcr/vcr | Record/replay HTTP to cassettes | Record → deterministic replay | Client-outbound HTTP only | No |
| **VCR.py / go-vcr / EasyVCR / Polly.js / OkReplay** | e.g. https://github.com/dnaeon/go-vcr | Language ports of the same idea | Same | Same | No |

### Browser E2E

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Playwright** | https://playwright.dev/ | Browser automation + assertions | Can drive apps that hit APIs | UI-centric; store contracts DIY | Only if you assert DB yourself |
| **Cypress** | https://www.cypress.io/ | Browser E2E | Same | Same | Same |

Alibi’s optional browser drive authors UI actions into cases; verify-live still gates on SDK side-effect diffs.

### Traffic replay & shadow comparison

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **GoReplay** | https://goreplay.org/ | Capture live HTTP; replay to another env | Real traffic as workload | You own state isolation & assertions; response-centric | No |
| **Diffy (Twitter archive)** | https://github.com/twitter/diffy | Proxy; candidate vs dual known-good | Regression via response diff | Archived; HTTP responses only | No |
| **Opendiffy** | https://github.com/opendiffy/diffy | Maintained Diffy fork | Same | Source-available (CC BY-NC-ND), not OSS | No |
| **mroki** | https://github.com/pedrobarco/mroki | Mirror + JSON response diff | Shadow testing | Response-only | No |

### Service virtualization

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **WireMock** | https://wiremock.org/ | HTTP stub server; record/playback | Record dependencies | Virtualizes **dependencies**, doesn’t contract your service’s DB writes | No |
| **MockServer** | https://www.mock-server.com/ | Expectation-based HTTP/HTTPS mocks | Same family as WireMock | Same boundary | No |
| **Hoverfly** | https://docs.hoverfly.io/ | Proxy capture/simulate; Diff mode | Capture + drift detection for mocks | Same boundary: HTTP simulation | No |

### Containers & ephemeral DBs

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Testcontainers** | https://testcontainers.com/ | Real Postgres/Redis/etc. in tests | Live stores; isolation patterns | No traffic recording or mutation contracts | No (infra only) |
| **Neon / branchable Postgres** | vendor docs | DB branches for isolated state | Enables baseline-like restore | Not an API contract product by itself | N/A |

### Snapshot / approval testing

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **ApprovalTests** | https://approvaltests.com/ | Approve golden files; review diffs | Approve / update golden UX | Author must serialize API and/or DB; no auto span capture | Only if you hand-snapshot state |
| **Insta / Verify / Jest snapshots** | https://insta.rs/ | Snapshot assertions | Same approve loop | Same | Same |
| **Fivetran Connector SDK regression** | https://fivetran.com/docs/connector-sdk/testing/regression-testing | Record `@action` I/O + warehouse.db; replay & diff | Record → compare DB-like artifacts | Connector-specific, not general API backends | Warehouse file diff, not request-span SQL/Redis |

### Observability-based testing

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Tracetest** | https://docs.tracetest.io/ · https://github.com/kubeshop/tracetest | Trigger request; assert on OTel spans | Side effects **visible as spans** | Asserts telemetry attributes, not before/after row/key diffs or baselines | Partial — DB **spans**, not mutation contracts |
| **OTel testkits** | e.g. Java `OpenTelemetryExtension` | Unit-assert exported spans | Span-shaped expectations | Instrumentation/unit scope | No store state |

### Workflow engines

| Name | Link | What | Overlap | Differs | Span-tied DB/Redis mutations? |
|------|------|------|---------|---------|-------------------------------|
| **Temporal replay** | https://docs.temporal.io/develop/typescript/best-practices/testing-suite | Replay event histories for workflow determinism | Recorded history → replay → fail on drift | Workflow event log, not HTTP+SQL/Redis API contracts | No |

## Feature matrix (Alibi-critical axes)

| Product | Backend SDK / in-process | Records inbound API | Captures SQL/Redis I/O | **Mutation contract (before/after)** | **Baseline + reset** | **Verify-live** (real stores) | Mock deps on replay | Approve / re-record UX | OSS |
|---------|--------------------------|---------------------|------------------------|--------------------------------------|----------------------|-------------------------------|---------------------|------------------------|-----|
| **Alibi** | Yes | Yes | Yes | **Yes** | **Yes** | **Yes** | Optional later | **Yes** | **Yes** |
| Tusk Drift | Yes | Yes | Yes (as mocks) | No | No | No (mocked) | Yes | Cloud AI approve/fix | SDK OSS; cloud commercial |
| Keploy | Proxy/eBPF | Yes | Yes (as mocks) | No | No | No (mocked) | Yes | Re-record / noise | Yes |
| Speedscale / proxymock | Proxy | Yes | Wire capture | No | Snapshot traffic, not store baseline | Optional live deps | Default mocks | Transforms / re-capture | Proprietary |
| Bitfab | Yes | Function/agent traces | Postgres branch | No (time-travel DB) | Branch = instant snapshot | Branched live Postgres | Child mocks | Trace-centric | Commercial |
| Tracetest | Via OTel | Trigger | Span attrs | No | No | Against live system | N/A | Edit specs | Core OSS |
| GoReplay / Diffy | Network | Capture/mirror | No | No | DIY | Against target env | DIY | DIY | GoReplay OSS; Diffy archived |
| Pact / VCR / WireMock | N/A / client / proxy | Consumer or outbound | No | No | No | N/A | Stubs/cassettes | Re-record | Yes |
| Playwright / Cypress | No (browser) | Via UI | DIY | DIY | DIY | Against whatever you hit | N/A | DIY | Yes / freemium |
| Postman et al. | No | Manual | No | No | No | Against whatever you hit | Mocks | Manual | Mixed |
| Testcontainers | No | No | N/A | DIY | DIY seed/reset | Yes | No | N/A | Yes |
| ApprovalTests | No | DIY | DIY | DIY snapshot | N/A | DIY | N/A | **Yes** | Yes |
| Temporal | Workflow SDK | History | N/A | Event history | N/A | Replay sandbox | Activities separate | Patch / version | SDKs OSS |

## White space

1. **Side-effect contract as the artifact** — ordered **mutations + selective reads** for SQL/Redis keyed to the inbound step/span.
2. **Verify-live** — re-execute against **real** sandbox stores after **baseline restore**, and diff touched rows/keys. Closest products deliberately **eliminate** store side effects on replay.
3. **Baseline as a first-class product object** — versioned SQL+Redis snapshots pinned by case; reset semantics; schema fingerprint.
4. **Failure resolution UX** — approve · re-record · fix, aimed at cross-team drift on **state**, not only response JSON.
5. **Open-source SDK + plugins** in the app process, BYO staging — vs K8s operators, eBPF root, or closed enterprise traffic platforms.

**Risk to watch:** Tusk Drift and Keploy already own mindshare for “record API + DB/Redis automatically.” Alibi must lead with **verify-live mutation contracts + baselines**, or it reads as a slower mock-replay tool.

## Sources (primary)

- Tusk Drift overview & Node SDK docs/repo
- Keploy docs (record/replay, Universal Mocker)
- Speedscale traffic replay & proxymock docs
- Bitfab DB branching & replay mocking docs
- Pact “when to use” (side effects explicitly out of scope)
- GoReplay / Diffy / Opendiffy
- WireMock; MockServer; Hoverfly Diff mode
- Playwright / Cypress
- Testcontainers; ApprovalTests / Insta
- Tracetest & OTel demo materials
- Temporal replay testing docs
- Postman / Insomnia / Hoppscotch
- Fivetran Connector SDK regression testing
