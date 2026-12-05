# Alibi.AI Mintlify docs

- Config: `docs.json` in this directory
- Narratives use **Junnu** and **Laddu** only (no Alice/Bob; no mascot meta lines)
- Python-first SDK examples; Node for parity
- OpenAPI must match `apps/control-plane/src/api/routes.ts` — regenerate with `npm run openapi`
- SDK reference MDX under `sdk/python` and `sdk/node` is generated — regenerate with `npm run sdk-ref`
- HTTP source of truth is control-plane TypeScript routes; SDKs consume that API (not “Node over Python”)
- Prefer rewriting accurate repo Markdown into MDX rather than dumping raw files

Run `npx mint@latest instructions` before large Mintlify config changes.
