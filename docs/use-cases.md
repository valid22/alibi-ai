# Use cases — why Alibi beats mocks alone

> [Docs index](./README.md) · [FAQ](./faq.md) · [Competitive landscape](./competitive-landscape.md)

## The coffee-shop checkout (primary demo)

Alibi ships `apps/demo-coffee-py` (FastAPI) and `apps/demo-coffee` (Express): a tiny coffee shop with **real** Postgres and Redis side effects.

### Journey (Junnu’s latte)

| Step | API | Side effects that matter |
|------|-----|--------------------------|
| 1 | `GET /menu` | Reads `menu_items` (and may warm Redis `menu:v1`) |
| 2 | `POST /orders` `{ drinkId, qty }` | **INSERT** into `orders`; Redis order status key |
| 3 | `POST /orders/:id/pay` | **INSERT** into `payments`; Redis status → `paid` |

Smoke path: `./scripts/smoke_record_verify.sh` after `docker compose up --build` (records as Junnu).

### What “mocks alone” miss

Suppose a teammate “simplifies” payment while Junnu’s case still expects Redis `paid`:

- HTTP still returns `200` and a payment JSON body.
- But the handler **stops updating Redis**, or writes `amount_cents` wrong, or inserts two payment rows.

| Approach | Result |
|----------|--------|
| Assert response JSON only (Postman / Pact-style) | **Pass** — shape looks fine |
| Record outbound DB as **mocks** and replay without a live store | **Pass** — mocks replay the old queries; they never prove today’s code still mutates state |
| **Alibi verify-live** (Laddu or CI on Junnu’s case) | **Fail** — baseline restore + live diff catches missing Redis key update / wrong row |

The contract is the **ordered mutations and in-span reads**, not the HTTP envelope alone.

### Multi-service / multi-writer state

Checkout is rarely one table. In the demo:

- Postgres holds durable orders and payments.
- Redis holds cache and status keys used by later reads.
- IDs come from Redis counters so restores stay deterministic.

A mock that stubs Redis “always return paid” hides races where Pay never wrote the key. Alibi fails that case because verify-live re-executes against a restored sandbox and compares touched keys/rows.

### Concurrent recorders (Junnu and Laddu)

Isolation modes give each Record session its own sandbox (`sandboxId`):

1. Junnu starts Record → checks out sandbox A → orders a latte.
2. Laddu starts Record → checks out sandbox B → orders an espresso.
3. Their SQL schemas / Redis prefixes do not collide.
4. Live sessions stay **private** (Laddu cannot read Junnu’s recording session).
5. After Junnu **saves a case**, Laddu sees it project-wide and can verify-live or approve.

Try: `./scripts/smoke_junnu_laddu_sandboxes.sh`.

### Failure resolution UX

When verify-live fails on Junnu’s case:

1. **Approve** — intentional product change; update the golden case from the run (Junnu or Laddu with approver role).
2. **Re-record** — journey path changed; Junnu captures a new case (optionally new baseline).
3. **Fix** — bug in the service; ship a fix and re-verify.
4. **Suppress field** — volatile id/timestamp; ignore rule, then re-verify.

That loop is aimed at **cross-team drift on state**, not only “response JSON changed.”

---

## Other good fits

| Fit | Why Alibi |
|-----|-----------|
| API teams with shared staging sandboxes | BYO staging + fail-closed sandbox header; baselines not “whoever last polluted staging” |
| CI gates on side effects | Immediate or queued verify-live; junit/SARIF on mutation diffs |
| SQLAlchemy / Redis hashes & streams | First-class plugins observe hashes/streams and SQLAlchemy engines |
| Kafka / S3 / queue side effects | Optional plugins with snapshot/restore (in-memory defaults today) |

## Poor fits (use something else)

| Need | Better tool |
|------|-------------|
| Consumer-driven HTTP contract only | Pact |
| Stub a third-party HTTP API | WireMock / MockServer |
| Full browser E2E visual/UI assertions | Playwright / Cypress |
| Disposable containers without recording | Testcontainers |
| Offline outbound HTTP cassette | VCR |

See [competitive-landscape.md](./competitive-landscape.md) for the full “use X when / use Alibi when” table.
