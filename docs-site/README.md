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

## OpenAPI

```bash
node scripts/generate-openapi.mjs
```

Inventory mirrors `apps/control-plane/src/api/routes.ts` (57 operations). Do not invent endpoints.

## Hosting

See [Deploy the docs](./guides/deploy.mdx):

1. Connect `valid22/alibi-ai` + subdirectory `/docs-site` in the Mintlify dashboard (Free plan).
2. Custom domain `alibi.itsdote.tech` → CNAME `cname.mintlify.builders` after TXT verification.
3. Until then, Pages keeps serving the improved static build from `.github/workflows/docs-pages.yml`.
