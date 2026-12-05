# Alibi.AI documentation site

Mintlify docs for [valid22/alibi-ai](https://github.com/valid22/alibi-ai).

**Preferred public host:** Mintlify Free → `https://alibi.itsdote.tech` (full UI).  
**Fallback:** GitHub Pages static mirror with Mintlify-like chrome (tabs / Ctrl+K / cards).

## Preview (true Mintlify UI)

```bash
cd docs-site
npx mint@latest validate
npx mint@latest dev
```

## OpenAPI + SDK reference

```bash
npm run openapi    # from apps/control-plane/src/api/routes.ts (HTTP source of truth)
npm run sdk-ref    # Python AST + Node TypeScript AST → sdk/python, sdk/node
```

OpenAPI inventory mirrors control-plane **TypeScript** routes (57 operations). SDKs consume that HTTP API; they are not an alternate contract. Do not invent endpoints.

## Hosting

Mintlify Free is preferred; GitHub Pages (`.github/workflows/docs-pages.yml`) remains the static fallback until DNS points at Mintlify.
