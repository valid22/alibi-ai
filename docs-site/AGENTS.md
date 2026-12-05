# Alibi.AI Mintlify docs

- Config: `docs.json` in this directory
- Narratives use **Junnu** and **Laddu** only (no Alice/Bob; no mascot meta lines)
- Python-first SDK examples; Node for parity
- OpenAPI must match `apps/control-plane/src/api/routes.ts` — regenerate with `node scripts/generate-openapi.mjs`
- Prefer rewriting accurate repo Markdown into MDX rather than dumping raw files

Run `npx mint@latest instructions` before large Mintlify config changes.
