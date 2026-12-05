# Alibi.AI documentation site

Mintlify docs for [valid22/alibi-ai](https://github.com/valid22/alibi-ai).

## Preview

```bash
cd docs-site
npx mint@latest dev
```

Validate:

```bash
npx mint@latest validate
```

## OpenAPI

```bash
node scripts/generate-openapi.mjs
```

Inventory mirrors `apps/control-plane/src/api/routes.ts` (57 operations). Do not invent endpoints.

## GitHub Pages (free static mirror)

```bash
node scripts/generate-openapi.mjs
node scripts/build-static.mjs
```

Output: flat `_site/` (homepage at `_site/index.html`) plus `CNAME` → `alibi.itsdote.tech`. Links are path-relative so both mounts work:

- `https://valid22.github.io/alibi-ai/`
- `https://alibi.itsdote.tech/`

Deploy via `.github/workflows/docs-pages.yml`.

Owner: **Settings → Pages → Source: GitHub Actions**, then custom domain + DNS (see [Deploy the docs](./guides/deploy.mdx)).
