# Isolation mode 5 — Kubernetes Job/Pod sandboxes

Per Record/Verify session the control plane:

1. Renders `sandbox-job.yaml` (Job + Service in `ALIBI_K8S_NAMESPACE`)
2. Runs `kubectl apply`
3. Returns SQL/Redis connection bindings (NodePort host ports by default)
4. On session stop: `kubectl delete job/svc …`

## Run with a cluster

```bash
# kind (preferred) — map NodePorts used by the first few sandboxes
cat > /tmp/alibi-kind.yaml <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    extraPortMappings:
      - containerPort: 30011
        hostPort: 30011
      - containerPort: 30012
        hostPort: 30012
      - containerPort: 30013
        hostPort: 30013
      - containerPort: 30111
        hostPort: 30111
      - containerPort: 30112
        hostPort: 30112
      - containerPort: 30113
        hostPort: 30113
EOF
kind create cluster --name alibi --config /tmp/alibi-kind.yaml

# If the kind node cannot pull from Docker Hub, preload images from the host:
docker pull postgres:16-alpine redis:7-alpine
docker save postgres:16-alpine | docker exec -i alibi-control-plane ctr -n k8s.io images import -
docker save redis:7-alpine | docker exec -i alibi-control-plane ctr -n k8s.io images import -

export KUBECONFIG=~/.kube/config
export ALIBI_K8S_NAMESPACE=alibi-sandboxes
# Fail closed: Session Start returns 400 when apply/wait fails (no logical PASS).
export ALIBI_K8S_FAIL_CLOSED=1
# optional image overrides
# export ALIBI_K8S_POSTGRES_IMAGE=postgres:16-alpine
# export ALIBI_K8S_REDIS_IMAGE=redis:7-alpine

# Compose CP: mount kubeconfig (see docker-compose.yml KUBECONFIG_HOST)
#   KUBECONFIG_HOST=$HOME/.kube/config ALIBI_K8S_FAIL_CLOSED=1 docker compose up --build

pnpm --filter @alibi/control-plane start
curl -sS -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions \
  -H 'content-type: application/json' \
  -H 'x-alibi-api-key: laddu-key-demo' \
  -d '{"recorder":"laddu","isolationMode":"k8s_job"}'
```

When host NodePort is awkward (common on kind + docker-proxy), the control plane
auto-falls back to `kubectl port-forward` and rewrites the session SQL/Redis
endpoints to `127.0.0.1:1543x` / `127.0.0.1:1643x` (`k8s.status=applied+port-forward`).

Manual alternative:

```bash
kubectl -n alibi-sandboxes port-forward svc/<jobName> 15433:5432 16380:6379
```

## CI / no cluster

Without `kubectl` or a reachable API server the control plane still returns a
**logical** sandbox binding (`k8s.status` explains the skip) unless
`ALIBI_K8S_FAIL_CLOSED=1` (Session Start then returns 400). Session Start /
Stop and SDK pin paths work the same as mode 4’s docker-absent path when fail-closed
is off.

```bash
./scripts/smoke_isolation_56.sh
```
