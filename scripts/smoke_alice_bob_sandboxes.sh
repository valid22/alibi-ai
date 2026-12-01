#!/usr/bin/env bash
# Concurrent Record: Alice and Bob each get a distinct sandbox_id (warm pool default).
set -euo pipefail
CP="${ALIBI_CONTROL_PLANE_URL:-http://127.0.0.1:4100}"

echo "== pool =="
curl -sf "$CP/api/projects/demo-coffee/sandboxes" | tee /tmp/alibi-pool.json | python3 -m json.tool | head -40

echo "== Alice Start =="
ALICE=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"alice","isolationMode":"warm_pool"}')
echo "$ALICE" | tee /tmp/alibi-alice-session.json | python3 -m json.tool | head -40
AID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['sandboxId'])" <<<"$ALICE")

echo "== Bob Start =="
BOB=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"bob","isolationMode":"warm_pool"}')
echo "$BOB" | tee /tmp/alibi-bob-session.json | python3 -m json.tool | head -40
BID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['sandboxId'])" <<<"$BOB")

echo "== mode 1 direct =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"carol","isolationMode":"schema_prefix"}' | tee /tmp/alibi-carol.json | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['sandbox']['mode'], d['sandbox']['sql']['schema'], d['sandbox']['redis']['prefix'])"

echo "== mode 2 direct =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"dave","isolationMode":"dedicated_db"}' | tee /tmp/alibi-dave.json | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['sandbox']['mode'], d['sandbox']['sql']['database'], d['sandbox']['redis']['db'])"

echo "== mode 4 docker_session (logical if docker absent) =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"erin","isolationMode":"docker_session"}' | tee /tmp/alibi-erin.json | python3 -c "import json,sys; d=json.load(sys.stdin); s=d['sandbox']; print(s['mode'], s.get('docker',{}).get('composeProject'), s.get('docker',{}).get('status'))"

echo "== mode 5 k8s_job (logical if kubectl/cluster absent) =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"frank","isolationMode":"k8s_job"}' | tee /tmp/alibi-frank.json | python3 -c "import json,sys; d=json.load(sys.stdin); s=d['sandbox']; print(s['mode'], s.get('k8s',{}).get('jobName'), s.get('k8s',{}).get('status'))"

echo "== mode 6 branch_db (local TEMPLATE / empty fallback) =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"grace","isolationMode":"branch_db"}' | tee /tmp/alibi-grace.json | python3 -c "import json,sys; d=json.load(sys.stdin); s=d['sandbox']; print(s['mode'], s.get('branch',{}).get('provider'), s.get('branch',{}).get('branchId'), s.get('branch',{}).get('status'))"

python3 - << PY
import json
alice=json.load(open("/tmp/alibi-alice-session.json"))
bob=json.load(open("/tmp/alibi-bob-session.json"))
assert alice["sandboxId"] != bob["sandboxId"], "Alice and Bob must get different sandboxes"
assert alice["sandbox"]["sql"]["schema"] != bob["sandbox"]["sql"]["schema"] or alice["sandbox"]["mode"] != "schema_prefix"
print("OK alice", alice["sandboxId"][:8], alice["sandbox"]["label"], "bob", bob["sandboxId"][:8], bob["sandbox"]["label"])
PY
