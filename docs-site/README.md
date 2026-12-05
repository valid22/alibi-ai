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

Output: flat `_site/` (homepage at `_site/index.html`). Absolute links use prefix `/alibi-ai` because project Pages mounts the artifact at `https://valid22.github.io/alibi-ai/`. Deploy via `.github/workflows/docs-pages.yml`.

Owner one-time step: repo **Settings → Pages → Source: GitHub Actions**.

See [Deploy the docs](./guides/deploy.mdx).
