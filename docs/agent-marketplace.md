# Alibi marketplace submission copy

**Alibi • Check API side effects before and after a code change**

A payment endpoint can return 200 while writing the wrong amount. Ask your coding agent to record a checkout, replay it in an isolated environment and identify the first changed PostgreSQL or Redis observation. Inspect results from the terminal or use the included local MCP server.

**Suggested category** Developer tools / testing. **License** MIT. **Release** 0.1.0 developer preview.

**Try it** “Use Alibi to inspect checkout coverage. Verify the same cases before and after my refactor. Report any missing evidence and leave approval decisions to me.”

**Requirements** Node 20+, a running compatible Alibi control plane and SDK, isolated test stores and prepared fixtures. See the [installation guide](../skills/alibi/README.md). No paid data providers required. Use trusted local test cases only. Verification runs real requests and restores test data. Agent-visible metadata can include route names, field paths and cache keys.

## Release checklist

1. From skills/alibi run `npm ci --ignore-scripts` and `npm test`. From the repository root run `pnpm build`, `pnpm typecheck` and `pnpm test`.
2. In a disposable host demo run `pnpm smoke`. Configure the CLI for that same demo with writes enabled. In skills/alibi run `node test/live.mjs` against FastAPI. This creates diagnostic cases including a deliberate mismatch and missing report.
3. Run `bash scripts/package-agent.sh` from the repository root. It creates dist/agent/alibi.zip, the npm tarball and SHA256SUMS. Extract into a fresh directory, verify checksums and repeat the CLI and MCP checks.
4. Publish the matching source revision before distributing. Confirm seller identity, platform format, pricing and terms with the marketplace. Upload only the reviewed release files. Do not include local credentials, captures or databases.
