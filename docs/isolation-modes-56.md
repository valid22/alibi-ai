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

**`local` (CI-friendly):** `CREATE DATABASE alibi_br_* TEMPLATE <template>` via `psql`,
falling back to an empty DB when the template is busy/unavailable.

**`neon`:** `POST /projects/:id/branches`; soft-falls back to local when credentials
or the API call fail so Session Start never hard-crashes in CI.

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
