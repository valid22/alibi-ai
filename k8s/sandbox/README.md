# Isolation mode 5 — Kubernetes Job/Pod sandboxes

Per Record/Verify session the control plane:

1. Renders `sandbox-job.yaml` (Job + Service in `ALIBI_K8S_NAMESPACE`)
2. Runs `kubectl apply`
3. Returns SQL/Redis connection bindings (NodePort host ports by default)
4. On session stop: `kubectl delete job/svc …`

## Run with a cluster

```bash
# kind / minikube / remote kubeconfig
export KUBECONFIG=~/.kube/config
export ALIBI_K8S_NAMESPACE=alibi-sandboxes
# optional image overrides
# export ALIBI_K8S_POSTGRES_IMAGE=postgres:16-alpine
# export ALIBI_K8S_REDIS_IMAGE=redis:7-alpine

pnpm --filter @alibi/control-plane start
curl -sS -X POST http://127.0.0.1:4100/api/projects/demo-coffee/sessions \
  -H 'content-type: application/json' \
  -d '{"recorder":"k8s","isolationMode":"k8s_job"}'
```

Port-forward alternative when NodePort is awkward:

```bash
kubectl -n alibi-sandboxes port-forward svc/<jobName> 15433:5432 16380:6379
```

## CI / no cluster

Without `kubectl` or a reachable API server the control plane still returns a
**logical** sandbox binding (`k8s.status` explains the skip). Session Start /
Stop and SDK pin paths work the same as mode 4’s docker-absent path.

```bash
./scripts/smoke_isolation_56.sh
```
