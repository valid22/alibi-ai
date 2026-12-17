#!/usr/bin/env bash
# Smoke: record a step via SDK → save case → verify-live against demo.
# Prerequisites: control-plane :4100, demo-coffee-py :4200 with ALIBI_MODE=record
# and Postgres/Redis available to the demo.
set -euo pipefail

CP="${ALIBI_CONTROL_PLANE_URL:-http://127.0.0.1:4100}"
DEMO="${DEMO_URL:-http://127.0.0.1:4200}"
# Live sessions are private to the recorder — use seeded Junnu demo key.
AUTH=(-H "x-alibi-api-key: ${ALIBI_API_KEY:-junnu-key-demo}")
HDR=(-H "x-alibi-sandbox: 1" -H "content-type: application/json")

echo "== health =="
curl -sf "$CP/api/health" | tee /tmp/alibi-cp-health.json
# Demo is fail-closed in record/verify — mark sandbox traffic for health too.
curl -sf "${HDR[@]}" "$DEMO/health" | tee /tmp/alibi-demo-health.json
echo

echo "== seed default schema + capture baseline =="
# Baseline capture still needs an explicit seed of the shared schema.
# Per-sandbox menu is auto-seeded on first GET /menu (no manual seed step).
curl -sf "${HDR[@]}" -X POST "$DEMO/admin/seed" | tee /tmp/alibi-seed.json
echo
curl -sf "${HDR[@]}" -X POST "$DEMO/admin/capture-baseline" | tee /tmp/alibi-baseline.json
echo

echo "== start record session (warm pool checkout) =="
SESSION=$(curl -sf "${AUTH[@]}" -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' -d '{"recorder":"Junnu","isolationMode":"warm_pool"}')
echo "$SESSION" | tee /tmp/alibi-session.json
SID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" <<<"$SESSION")
SBX=$(python3 -c "import json,sys; print(json.load(sys.stdin).get('sandboxId') or '')" <<<"$SESSION")
echo "sandbox_id=$SBX"

echo "== drive demo (SDK uploads steps; menu auto-seeds the sandbox) =="
export ALIBI_SESSION_ID="$SID"
SBXH=(-H "x-alibi-session-id: $SID")
if [[ -n "$SBX" ]]; then
  SBXH+=(-H "x-alibi-sandbox-id: $SBX")
  # Reused pool slots can have stale counters. Reset only the allocated demo
  # sandbox, without the session header so setup is excluded from the case.
  curl -fsS "${HDR[@]}" -H "x-alibi-sandbox-id: $SBX" -X POST "$DEMO/admin/seed" >/dev/null
fi
curl -sf "${HDR[@]}" "${SBXH[@]}" "$DEMO/menu" | tee /tmp/alibi-menu.json
echo
# Fail fast if auto-seed did not populate the checked-out sandbox.
python3 - <<'PY'
import json, sys
menu = json.load(open("/tmp/alibi-menu.json"))
items = menu.get("items") or []
assert items, f"menu empty after Record Start sandbox — auto-seed failed: {menu}"
print(f"menu_ok items={len(items)} ids={[i.get('id') for i in items]}")
PY
ORDER=$(curl -sf "${HDR[@]}" "${SBXH[@]}" \
  -X POST "$DEMO/orders" -d '{"drinkId":"latte","qty":1}')
echo "$ORDER" | tee /tmp/alibi-order.json
OID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" <<<"$ORDER")
curl -sf "${HDR[@]}" "${SBXH[@]}" \
  -X POST "$DEMO/orders/$OID/pay" -d '{}' | tee /tmp/alibi-pay.json
echo

echo "== session steps =="
curl -sf "${AUTH[@]}" "$CP/api/sessions/$SID" | tee /tmp/alibi-session-after.json
echo

curl -fsS "${AUTH[@]}" -X POST "$CP/api/sessions/$SID/stop" >/dev/null
echo "== save case =="
CASE=$(curl -sf "${AUTH[@]}" -X POST "$CP/api/sessions/$SID/save-case" \
  -H 'content-type: application/json' \
  -d '{"name":"smoke checkout","tags":["smoke"]}')
echo "$CASE" | tee /tmp/alibi-case.json
CID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" <<<"$CASE")

echo "== verify-live =="
# Control plane orchestrator replays requests with x-alibi-mode: verify.
VERIFY=$(curl -sf "${AUTH[@]}" -X POST "$CP/api/projects/demo-coffee/verify-live" \
  -H 'content-type: application/json' \
  -d "{\"caseId\":\"$CID\",\"targetBaseUrl\":\"$DEMO\"}")
echo "$VERIFY" | tee /tmp/alibi-verify.json
echo
python3 - <<'CHECK'
import json
with open("/tmp/alibi-verify.json") as f:
    result = json.load(f)
run = result["run"]
if (run["status"] != "passed" or len(run["stepResults"]) != 3
        or not all(s["passed"] for s in run["stepResults"])
        or [r.get("status") for r in result["replay"]] != [200, 201, 200]):
    raise SystemExit("Checkout did not verify. Inspect /tmp/alibi-verify.json")
CHECK
echo "OK — artifacts under /tmp/alibi-*.json"
