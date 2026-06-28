#!/usr/bin/env bash
# End-to-end test for target-cart-mcp
# Usage: ./test-e2e.sh [host] (default: target-cart-mcp:8000)
set -euo pipefail

HOST="${1:-target-cart-mcp:8000}"
PASS=0; FAIL=0

ok()   { echo "  ✓ $1"; PASS=$((PASS + 1)); }
fail() { echo "  ✗ $1"; FAIL=$((FAIL + 1)); }

mcp_call() {
  local session="$1" id="$2" method="$3" params="$4"
  docker run --rm --network homelab alpine/curl:latest \
    -s --max-time 20 -X POST "http://$HOST/mcp" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -H "mcp-session-id: $session" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":$id,\"method\":\"$method\",\"params\":$params}" \
    2>/dev/null
}

echo ""
echo "=== target-cart-mcp end-to-end test ==="
echo "  host: $HOST"
echo ""

# ── 1. Health check ──────────────────────────────────────────────────────────
echo "1. Health check"
health=$(docker run --rm --network homelab alpine/curl:latest \
  -s -o /dev/null -w "%{http_code}" --max-time 5 "http://$HOST/health" 2>/dev/null)
[[ "$health" == "200" ]] && ok "GET /health → 200" || fail "GET /health → $health (expected 200)"

# ── 2. Initialize ────────────────────────────────────────────────────────────
echo "2. Initialize"
init_resp=$(docker run --rm --network homelab alpine/curl:latest \
  -s -D - --max-time 10 -X POST "http://$HOST/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"e2e-test","version":"1.0"}}}' \
  2>/dev/null)

SESSION=$(echo "$init_resp" | grep -i "mcp-session-id:" | awk '{print $2}' | tr -d '\r')
PROTO=$(echo "$init_resp" | grep '"protocolVersion"' | grep -o '"2024-11-05"' || true)

[[ -n "$SESSION" ]] && ok "Got session ID: $SESSION" || fail "No session ID in response"
[[ -n "$PROTO" ]] && ok "Protocol version 2024-11-05 negotiated" || fail "Bad protocolVersion in init response"

if [[ -z "$SESSION" ]]; then
  echo "Cannot continue without session ID."
  exit 1
fi

# ── 3. tools/list ────────────────────────────────────────────────────────────
echo "3. tools/list"
tools_resp=$(mcp_call "$SESSION" 2 "tools/list" "{}")
TOOLS=$(echo "$tools_resp" | grep -o '"name":"[^"]*"' | sed 's/"name":"//;s/"//' | tr '\n' ' ')
echo "  tools: $TOOLS"

for tool in search_products get_product check_store_availability create_share_a_cart_link; do
  echo "$tools_resp" | grep -q "\"name\":\"$tool\"" \
    && ok "tool $tool present" \
    || fail "tool $tool MISSING"
done

# Ensure no browser/session tools leaked back in
for bad in add_to_cart login logout view_cart clear_cart checkout; do
  echo "$tools_resp" | grep -q "\"name\":\"$bad\"" \
    && fail "unexpected browser tool $bad found" \
    || ok "browser tool $bad correctly absent"
done

# ── 4. search_products ───────────────────────────────────────────────────────
echo "4. search_products"
search_resp=$(mcp_call "$SESSION" 3 "tools/call" \
  '{"name":"search_products","arguments":{"query":"organic milk","max_price":10}}')
echo "$search_resp" | grep -q 'Found' \
  && ok "search_products returned product list" \
  || fail "search_products: unexpected response (raw: ${search_resp:0:200})"

TCIN=$(echo "$search_resp" | grep -o 'TCIN: [0-9]*' | head -1 | awk '{print $2}')
TITLE=$(echo "$search_resp" | grep -o '1\. [^\\.]*' | head -1 | sed 's/^1\. //')
[[ -n "$TCIN" ]] && ok "Got TCIN: $TCIN (${TITLE:0:40}...)" || fail "No TCIN in search results"

# ── 5. get_product ───────────────────────────────────────────────────────────
echo "5. get_product"
if [[ -n "$TCIN" ]]; then
  prod_resp=$(mcp_call "$SESSION" 4 "tools/call" \
    "{\"name\":\"get_product\",\"arguments\":{\"tcin\":\"$TCIN\"}}")
  echo "$prod_resp" | grep -q 'TCIN:' \
    && ok "get_product returned product details" \
    || fail "get_product: unexpected response (raw: ${prod_resp:0:200})"
else
  fail "get_product: skipped (no TCIN from search)"
fi

# ── 6. create_share_a_cart_link ──────────────────────────────────────────────
echo "6. create_share_a_cart_link"
CTCIN="${TCIN:-13374680}"
CTITLE="${TITLE:-Organic Whole Milk}"
CART_PAYLOAD="{\"name\":\"create_share_a_cart_link\",\"arguments\":{\"items\":[{\"tcin\":\"$CTCIN\",\"title\":\"$CTITLE\",\"quantity\":1}],\"cart_title\":\"e2e test cart\"}}"
share_resp=$(mcp_call "$SESSION" 5 "tools/call" "$CART_PAYLOAD")
CART_URL=$(echo "$share_resp" | grep -o 'https://shoppingcartshare\.com/shared/cart/[A-Za-z0-9]*' | head -1)
[[ -n "$CART_URL" ]] \
  && ok "create_share_a_cart_link returned URL: $CART_URL" \
  || fail "create_share_a_cart_link: no cart URL (raw: ${share_resp:0:300})"

# ── Summary ──────────────────────────────────────────────────────────────────
echo ""
echo "=== Results: $PASS passed, $FAIL failed ==="
[[ $FAIL -eq 0 ]] && exit 0 || exit 1
