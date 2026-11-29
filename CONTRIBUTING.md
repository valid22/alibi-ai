# Contributing to Alibi.AI

Thanks for helping. Alibi is early alpha — small, accurate changes beat large speculative ones.

## Development setup

```bash
pnpm install
pnpm build
pnpm typecheck
```

Optional Python SDK:

```bash
pip install -e "python/alibi_sdk[dev]"
pnpm test:python
```

Run the local stack:

```bash
pnpm --filter @alibi/control-plane dev   # :4100
pnpm --filter @alibi/demo-coffee dev     # :4200
```

See [docs/developer-quickstart.md](./docs/developer-quickstart.md).

## Guidelines

- Prefer changes that match the locked architecture in [docs/architecture-mvp.md](./docs/architecture-mvp.md).
- Keep README / docs honest about stubs vs implemented behavior ([docs/sdk-guide.md](./docs/sdk-guide.md) is the status source of truth).
- V1 direction is **verify-live** mutation contracts on real sandbox stores — not mocking SQL/Redis away for replay.
- Node packages: workspace `pnpm` filters under `packages/` and `apps/`. Python: `python/alibi_sdk` (middleware only; no SQL/Redis plugins yet).
- Do not publish packages or change the license without maintainers.

## Pull requests

1. Branch from latest `main`.
2. Keep PRs focused; update docs when behavior or status changes.
3. Ensure CI passes (`pnpm build`, `pnpm typecheck`, Python pytest).

## License

By contributing, you agree your contributions are licensed under the [MIT License](./LICENSE).
