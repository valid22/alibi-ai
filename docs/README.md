# Alibi.AI docs

Guides for the open-source tools + SDK monorepo. Start with the [root README](../README.md) for product overview and badges, then pick a doc below.

| Doc | Audience | What you’ll get |
|-----|----------|-----------------|
| [developer-quickstart.md](./developer-quickstart.md) | Anyone running the scaffold | Clone, build, start control plane + demo, record a step |
| [sdk-guide.md](./sdk-guide.md) | Backend integrators | Express / FastAPI install shapes, modes, plugins, implemented-vs-stubbed matrix |
| [architecture-mvp.md](./architecture-mvp.md) | Contributors & reviewers | Locked product decisions, domain hierarchy, MVP in/out, build order |
| [competitive-landscape.md](./competitive-landscape.md) | Positioning / research | Why Alibi is verify-live mutation contracts, not mock-replay |

## Mental model (short)

```
Project → Suite → Case → Step
         ↘ Baseline (versioned sandbox snapshot)
         ↘ Run (verify-live pass/fail + diffs)
```

Capture lives in your backend process via the SDK. The control plane stores cases, baselines, and runs. You bring your own staging sandbox (dedicated SQL schema/DB + Redis DB/prefix).

## Honesty check

This repo is **early alpha**. Middleware spans and the control-plane Record shell work; SQL/Redis plugins, step upload, baseline restore, and verify-live diffs are stubs or missing. The SDK guide’s status table is the source of truth for what ships today.
