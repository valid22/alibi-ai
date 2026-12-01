#!/usr/bin/env bash
# Isolation modes 5 (k8s_job) + 6 (branch_db).
# Works without a k8s cluster / Neon — control plane returns logical (or local) bindings.
set -euo pipefail
CP="${ALIBI_CONTROL_PLANE_URL:-http://127.0.0.1:4100}"
OUT="${ALIBI_SMOKE_OUT:-/tmp/alibi-isolation-56}"
mkdir -p "$OUT"

echo "== mode 5 k8s_job =="
K8S=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"laddu-k8s","isolationMode":"k8s_job"}')
echo "$K8S" | tee "$OUT/k8s-session.json" | python3 -m json.tool | head -60
python3 - << PY
import json
d=json.load(open("$OUT/k8s-session.json"))
s=d["sandbox"]
assert d["isolationMode"]=="k8s_job"
assert s["mode"]=="k8s_job"
assert s["dataPlane"]=="k8s_job"
assert s.get("k8s",{}).get("jobName")
assert s["sql"].get("connectionString")
print("OK k8s", s["k8s"]["jobName"], s["k8s"].get("status"), s["sql"]["connectionString"])
PY
K8S_SID=$(python3 -c "import json; print(json.load(open('$OUT/k8s-session.json'))['id'])")
K8S_SBX=$(python3 -c "import json; print(json.load(open('$OUT/k8s-session.json'))['sandboxId'])")

echo "== GET sandbox binding =="
curl -sf "$CP/api/sandboxes/$K8S_SBX" | tee "$OUT/k8s-sandbox.json" | python3 -c "import json,sys; s=json.load(sys.stdin); print(s['mode'], s['k8s']['namespace'], s['k8s']['status'])"

echo "== mode 6 branch_db =="
BR=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' \
  -d '{"recorder":"junnu-branch","isolationMode":"branch_db"}')
echo "$BR" | tee "$OUT/branch-session.json" | python3 -m json.tool | head -60
python3 - << PY
import json
d=json.load(open("$OUT/branch-session.json"))
s=d["sandbox"]
assert d["isolationMode"]=="branch_db"
assert s["mode"]=="branch_db"
assert s["dataPlane"]=="branch_db"
assert s.get("branch",{}).get("branchId")
assert s["redis"]["prefix"].startswith("alibi:br_")
print("OK branch", s["branch"]["provider"], s["branch"]["branchId"], s["branch"].get("status"), s["sql"].get("database"))
PY
BR_SID=$(python3 -c "import json; print(json.load(open('$OUT/branch-session.json'))['id'])")

echo "== create sandbox API modes 5+6 =="
curl -sf -X POST "$CP/api/projects/demo-coffee/sandboxes" \
  -H 'content-type: application/json' \
  -d '{"mode":"k8s_job","label":"direct-k8s","provision":false}' \
  | tee "$OUT/k8s-create.json" | python3 -c "import json,sys; s=json.load(sys.stdin); assert s['mode']=='k8s_job'; print(s['k8s']['status'])"
curl -sf -X POST "$CP/api/projects/demo-coffee/sandboxes" \
  -H 'content-type: application/json' \
  -d '{"mode":"branch_db","label":"direct-branch","provision":false}' \
  | tee "$OUT/branch-create.json" | python3 -c "import json,sys; s=json.load(sys.stdin); assert s['mode']=='branch_db'; print(s['branch']['status'])"

echo "== stop sessions (teardown) =="
curl -sf -X POST "$CP/api/sessions/$K8S_SID/stop" -H 'content-type: application/json' -d '{}' \
  | tee "$OUT/k8s-stop.json" > /dev/null
curl -sf -X POST "$CP/api/sessions/$BR_SID/stop" -H 'content-type: application/json' -d '{}' \
  | tee "$OUT/branch-stop.json" > /dev/null

# Released ephemeral sandboxes should 404
code=$(curl -s -o /dev/null -w '%{http_code}' "$CP/api/sandboxes/$K8S_SBX" || true)
echo "released sandbox GET status=$code (expect 404)"
test "$code" = "404"

echo "OK isolation 5+6 smoke"
