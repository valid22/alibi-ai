# Contributing to Alibi.AI

Thanks for helping. Alibi is early alpha — small, accurate changes beat large speculative ones.

## Development setup

```bash
pnpm install
pnpm build
pnpm typecheck
```

Python SDK (reference implementation):

```bash
pip install -e "python/alibi_sdk[dev]"
pnpm test:python
```

Node SDK / plugins:

```bash
pnpm test:node
```

Run the local stack:

```bash
# Recommended: full sandbox
docker compose up --build

# Or piecemeal
pnpm --filter @alibi/control-plane dev   # :4100
# FastAPI demo (primary): see apps/demo-coffee-py/README.md
pnpm --filter @alibi/demo-coffee dev     # Express demo
```

See [docs/developer-quickstart.md](./docs/developer-quickstart.md).

## Guidelines

- Prefer changes that match the locked architecture in [docs/architecture-mvp.md](./docs/architecture-mvp.md).
- Keep README / docs honest about shipped vs deferred behavior ([docs/sdk-guide.md](./docs/sdk-guide.md) is the status source of truth for the SDK).
- V1 direction is **verify-live** mutation contracts on real sandbox stores — not mocking SQL/Redis away for replay.
- Python-first for SDK examples; Node follows for parity (`packages/sdk-node`, `packages/plugin-*`).
- When docs change positioning or APIs, update [llms.txt](./llms.txt) / [docs/llms.md](./docs/llms.md) and the [FAQ](./docs/faq.md) in the same PR.
- Doc examples name Junnu as the recorder and Laddu for a second sandbox, verify, or approve.
- Do not publish packages or change the license without maintainers.

## Pull requests

1. Branch from latest `main`.
2. Keep PRs focused; update docs when behavior or status changes.
3. Ensure CI passes (`pnpm build`, `pnpm typecheck`, Python pytest, Node tests).

## License

By contributing, you agree your contributions are licensed under the [MIT License](./LICENSE).
