#!/usr/bin/env bash
# Smoke: record a step via SDK → save case → verify-live against demo.
# Prerequisites: control-plane :4100, demo-coffee-py :4200 with ALIBI_MODE=record
# and Postgres/Redis available to the demo.
set -euo pipefail

CP="${ALIBI_CONTROL_PLANE_URL:-http://127.0.0.1:4100}"
DEMO="${DEMO_URL:-http://127.0.0.1:4200}"
HDR=(-H "x-alibi-sandbox: 1" -H "content-type: application/json")

echo "== health =="
curl -sf "$CP/api/health" | tee /tmp/alibi-cp-health.json
curl -sf "$DEMO/health" | tee /tmp/alibi-demo-health.json
echo

echo "== seed + capture baseline =="
curl -sf -X POST "$DEMO/admin/seed" | tee /tmp/alibi-seed.json
echo
curl -sf -X POST "$DEMO/admin/capture-baseline" | tee /tmp/alibi-baseline.json
echo

echo "== start record session (warm pool checkout) =="
SESSION=$(curl -sf -X POST "$CP/api/projects/demo-coffee/sessions" \
  -H 'content-type: application/json' -d '{"recorder":"smoke","isolationMode":"warm_pool"}')
echo "$SESSION" | tee /tmp/alibi-session.json
SID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" <<<"$SESSION")
SBX=$(python3 -c "import json,sys; print(json.load(sys.stdin).get('sandboxId') or '')" <<<"$SESSION")
echo "sandbox_id=$SBX"

echo "== drive demo (SDK uploads steps) =="
export ALIBI_SESSION_ID="$SID"
SBXH=(-H "x-alibi-session-id: $SID")
if [[ -n "$SBX" ]]; then SBXH+=(-H "x-alibi-sandbox-id: $SBX"); fi
curl -sf "${HDR[@]}" "${SBXH[@]}" "$DEMO/menu" | tee /tmp/alibi-menu.json
echo
ORDER=$(curl -sf "${HDR[@]}" "${SBXH[@]}" \
  -X POST "$DEMO/orders" -d '{"drinkId":"latte","qty":1}')
echo "$ORDER" | tee /tmp/alibi-order.json
OID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" <<<"$ORDER")
curl -sf "${HDR[@]}" "${SBXH[@]}" \
  -X POST "$DEMO/orders/$OID/pay" -d '{}' | tee /tmp/alibi-pay.json
echo

echo "== session steps =="
curl -sf "$CP/api/sessions/$SID" | tee /tmp/alibi-session-after.json
echo

echo "== save case =="
CASE=$(curl -sf -X POST "$CP/api/sessions/$SID/save-case" \
  -H 'content-type: application/json' \
  -d '{"name":"smoke checkout","tags":["smoke"]}')
echo "$CASE" | tee /tmp/alibi-case.json
CID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['id'])" <<<"$CASE")

echo "== verify-live =="
# Demo must be restarted or env flipped to verify for full SDK verify path.
# Control plane orchestrator replays requests; set ALIBI_MODE=verify on demo for diffs.
VERIFY=$(curl -sf -X POST "$CP/api/projects/demo-coffee/verify-live" \
  -H 'content-type: application/json' \
  -d "{\"caseId\":\"$CID\",\"targetBaseUrl\":\"$DEMO\"}")
echo "$VERIFY" | tee /tmp/alibi-verify.json
echo
echo "OK — artifacts under /tmp/alibi-*.json"
