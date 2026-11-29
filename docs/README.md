# Alibi.AI docs

Start with the [root README](../README.md) for product overview, then pick a guide:

| Doc | Audience | Contents |
|-----|----------|----------|
| [developer-quickstart.md](./developer-quickstart.md) | Anyone running the scaffold | Clone, build, start control plane + demo, explore UI / record a step |
| [sdk-guide.md](./sdk-guide.md) | Backend integrators | Express / FastAPI shapes, modes, plugins, **implemented-vs-stubbed matrix** |
| [architecture-mvp.md](./architecture-mvp.md) | Contributors & reviewers | Locked product decisions, domain hierarchy, MVP in/out, build order |
| [competitive-landscape.md](./competitive-landscape.md) | Positioning / research | Why Alibi is verify-live mutation contracts, not mock-replay |

**Source of truth for “what ships today”:** the status table in [sdk-guide.md](./sdk-guide.md). This repo is early alpha — middleware spans and the control-plane UI work; SQL/Redis plugins, step upload, baseline restore, and verify-live APIs are stubs or missing.
