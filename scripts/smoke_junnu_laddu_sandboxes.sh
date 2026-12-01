#!/usr/bin/env bash
# Concurrent Record: Junnu and Laddu (cat brothers) each get a distinct sandbox_id (warm pool default).
set -euo pipefail
CP="${ALIBI_CONTROL_PLANE_URL:-http://127.0.0.1:4100}"

echo "== pool =="
curl -sf "$CP/api/projects/demo-coffee/sandboxes" | tee /tmp/alibi-pool.json | python3 -m json.tool | head -40

echo "== Junnu Start =="
JUNNU=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"junnu","isolationMode":"warm_pool"}')
echo "$JUNNU" | tee /tmp/alibi-junnu-session.json | python3 -m json.tool | head -40
AID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['sandboxId'])" <<<"$JUNNU")

echo "== Laddu Start =="
LADDU=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"laddu","isolationMode":"warm_pool"}')
echo "$LADDU" | tee /tmp/alibi-laddu-session.json | python3 -m json.tool | head -40
BID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['sandboxId'])" <<<"$LADDU")

echo "== mode 1 direct =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"junnu-schema","isolationMode":"schema_prefix"}' | tee /tmp/alibi-junnu-schema.json | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['sandbox']['mode'], d['sandbox']['sql']['schema'], d['sandbox']['redis']['prefix'])"

echo "== mode 2 direct =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"laddu-dedicated","isolationMode":"dedicated_db"}' | tee /tmp/alibi-laddu-dedicated.json | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['sandbox']['mode'], d['sandbox']['sql']['database'], d['sandbox']['redis']['db'])"

echo "== mode 4 docker_session (logical if docker absent) =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"junnu-docker","isolationMode":"docker_session"}' | tee /tmp/alibi-junnu-docker.json | python3 -c "import json,sys; d=json.load(sys.stdin); s=d['sandbox']; print(s['mode'], s.get('docker',{}).get('composeProject'), s.get('docker',{}).get('status'))"

echo "== mode 5 k8s_job (logical if kubectl/cluster absent) =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"laddu-k8s","isolationMode":"k8s_job"}' | tee /tmp/alibi-laddu-k8s.json | python3 -c "import json,sys; d=json.load(sys.stdin); s=d['sandbox']; print(s['mode'], s.get('k8s',{}).get('jobName'), s.get('k8s',{}).get('status'))"

echo "== mode 6 branch_db (local TEMPLATE / empty fallback) =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"junnu-branch","isolationMode":"branch_db"}' | tee /tmp/alibi-junnu-branch.json | python3 -c "import json,sys; d=json.load(sys.stdin); s=d['sandbox']; print(s['mode'], s.get('branch',{}).get('provider'), s.get('branch',{}).get('branchId'), s.get('branch',{}).get('status'))"

python3 - << PY
import json
junnu=json.load(open("/tmp/alibi-junnu-session.json"))
laddu=json.load(open("/tmp/alibi-laddu-session.json"))
assert junnu["sandboxId"] != laddu["sandboxId"], "Junnu and Laddu must get different sandboxes"
assert junnu["sandbox"]["sql"]["schema"] != laddu["sandbox"]["sql"]["schema"] or junnu["sandbox"]["mode"] != "schema_prefix"
print("OK junnu", junnu["sandboxId"][:8], junnu["sandbox"]["label"], "laddu", laddu["sandboxId"][:8], laddu["sandbox"]["label"])
PY
