# Isolation modes 5 & 6

> [Docs index](./README.md) · [SDK guide](./sdk-guide.md) · Modes 1–4 summary in the [README](../README.md#sandbox-isolation-modes-16)

Modes **1–6** all ship. Default remains **warm pool (3)**. This page covers create-on-checkout modes **5** and **6** (logical/local fallback when cluster or Neon credentials are absent).

## Mode 5 — `k8s_job`

Per Record/Verify session the control plane renders `k8s/sandbox/sandbox-job.yaml`
(Pod + NodePort Service) and runs `kubectl apply`. Session Stop deletes the Pod/Service.

| Env | Default | Purpose |
|-----|---------|---------|
| `ALIBI_K8S_NAMESPACE` | `alibi-sandboxes` | Target namespace |
| `ALIBI_K8S_MANIFEST_DIR` | `k8s/sandbox` | Template directory |
| `ALIBI_K8S_POSTGRES_IMAGE` | `postgres:16-alpine` | Postgres image |
| `ALIBI_K8S_REDIS_IMAGE` | `redis:7-alpine` | Redis image |

**CI / no cluster:** Start still succeeds with a **logical** binding (`k8s.status`
explains the skip). Same pattern as mode 4 without Docker.

```bash
curl -X POST .../sessions -d '{"isolationMode":"k8s_job","recorder":"laddu-k8s"}'
# Full cluster runbook: k8s/sandbox/README.md
```

## Mode 6 — `branch_db`

Branchable Postgres plus a dedicated Redis key prefix (`alibi:br_<slot>:`).

| Env | Default | Purpose |
|-----|---------|---------|
| `ALIBI_BRANCH_PROVIDER` | `local` | `local` or `neon` |
| `ALIBI_BRANCH_TEMPLATE_DB` | admin DB name | `CREATE DATABASE … TEMPLATE` source |
| `ALIBI_BRANCH_API_KEY` / `NEON_API_KEY` | — | Neon API bearer token |
| `ALIBI_NEON_PROJECT_ID` | — | Neon project |
| `ALIBI_NEON_PARENT_BRANCH` | `main` / template | Parent branch id/name |
| `ALIBI_NEON_API_BASE` | Neon v2 API | Override for mocks |
| `ALIBI_BRANCH_FAIL_CLOSED` | `0` | When `1` + `provider=neon`, missing creds → Session Start error (no local soft-PASS) |
| `ALIBI_K8S_FAIL_CLOSED` | `0` | When `1`, failed kubectl apply/wait → Session Start error (no logical PASS) |

**`local` (CI-friendly):** connects to the `postgres` maintenance DB, terminates
other sessions on the template, then `CREATE DATABASE alibi_br_* TEMPLATE <template>`
via `psql` (`branch.status=local:template`). If the template stays busy (common when
the live demo holds `alibi_sandbox`), falls back to an empty DB
(`branch.status=local:empty-fallback`).

Recommended under load: create a frozen template once and point
`ALIBI_BRANCH_TEMPLATE_DB` at it:

```bash
psql "$ADMIN" -c "CREATE DATABASE alibi_branch_template TEMPLATE alibi_sandbox"
psql "$ADMIN" -c "ALTER DATABASE alibi_branch_template WITH IS_TEMPLATE true ALLOW_CONNECTIONS false"
export ALIBI_BRANCH_TEMPLATE_DB=alibi_branch_template
```

Session Stop runs `DROP DATABASE … WITH (FORCE)` (no retention).

**`neon`:** `POST /projects/:id/branches`. Default soft-falls back to local when
credentials/API fail (CI). Set `ALIBI_BRANCH_FAIL_CLOSED=1` to refuse Session Start
instead of calling that a Neon success.

```bash
export ALIBI_BRANCH_PROVIDER=local
curl -X POST .../sessions -d '{"isolationMode":"branch_db","recorder":"junnu-branch"}'
```

## Smoke

```bash
# control plane on :4100
./scripts/smoke_isolation_56.sh
```

SDK bindings (Python + Node) map `k8s` / `branch` payloads and pin plugins on the
returned `sql.connectionString` + Redis prefix/URL — no plugin API changes required.
