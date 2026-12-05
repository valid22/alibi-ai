# Alibi.AI docs

Stable entry points for humans and LLMs. Start with the short “what is Alibi” blurb in the root [README](../README.md) or [llms.txt](../llms.txt).

**Published docs site (Mintlify):** [docs-site/](../docs-site/) — local preview `cd docs-site && npx mint@latest dev`. GitHub Pages: `https://valid22.github.io/alibi-ai/` · custom domain `https://alibi.itsdote.tech/` (DNS + Pages settings; see [deploy guide](../docs-site/guides/deploy.mdx)).

| Doc | Contents |
|-----|----------|
| [Developer quickstart](./developer-quickstart.md) | Numbered `docker compose` + record → verify |
| [SDK guide](./sdk-guide.md) | FastAPI / Express integration, env, isolation, resilience |
| [Use cases](./use-cases.md) | Junnu’s coffee-shop checkout vs mocks alone; Laddu concurrent / verify |
| [FAQ](./faq.md) | Short answers (product, workflow, technical) |
| [Competitive landscape](./competitive-landscape.md) | Fair comparison + “use X when / use Alibi when” |
| [Isolation modes 5–6](./isolation-modes-56.md) | k8s Job/Pod + branchable DBs |
| [Hosted environments](./hosted-environments.md) | Optional compose / managed staging path |
| [Browser recording](./browser-recording.md) | UI actions into Record sessions / cases |
| [Architecture & MVP](./architecture-mvp.md) | Locked product decisions |
| [llms.md](./llms.md) | Longer LLM-oriented product/API summary |

Root: [llms.txt](../llms.txt) · [CONTRIBUTING](../CONTRIBUTING.md)
