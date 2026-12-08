#!/usr/bin/env bash
# HSK Chain 테스트넷(133)에서 실제 HSP QA 결제 (기본 데모의 Sepolia 흐름과 따로 돈다)
#   apps/demo/hsk-testnet.sh up         # signer + 시장 분석 판매처(:7439, 결제 체인 133)
#   apps/demo/hsk-testnet.sh pay [sku]  # 데모 구매자(1번 계정)가 지갑 MCP로 한 건 산다 (기본 market-overview)
#   apps/demo/hsk-testnet.sh reconcile  # 확인 중인 결제를 HSP·체인에서 다시 확인 (finalized 뒤 증거 기록)
#   apps/demo/hsk-testnet.sh down
# 상태 폴더는 .countersign-hsk (기본 데모 .countersign과 지출 기록·내역을 섞지 않는다).
# 결제하는 계정에 HSK 테스트넷 USDC(0x8FE3…53c6, HSP get_chain_config 값)가 있어야 한다. 공개 faucet이 없다.
# 가스는 HSP 게이트웨이가 낸다. 증거 기록 가스는 사용자 0번 계정의 HSK 테스트넷 HSK.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
tsx="$root/node_modules/.bin/tsx"
export COUNTERSIGN_HOME="${COUNTERSIGN_HSK_HOME:-$root/.countersign-hsk}"
export COUNTERSIGN_POLICY="${COUNTERSIGN_HSK_POLICY:-$here/policy.testnet.json}"
export COUNTERSIGN_PAY_CHAIN_ID=133
export COUNTERSIGN_HSP_MODE=mcp
export COUNTERSIGN_HSP_MCP_URL="https://mcp-qa.hashkeymerchant.com/"
export COUNTERSIGN_HSP_MERCHANT_NAME="${COUNTERSIGN_HSP_MERCHANT_NAME:-Countersign}"
export COUNTERSIGN_EVIDENCE_REGISTRY="${COUNTERSIGN_EVIDENCE_REGISTRY:-0xb811f8bD9C6D6987009f56bc4796fE794a744290}"
export COUNTERSIGN_EVIDENCE_CHAIN_ID=133
PORT=7439
MARKET_PAY_TO="0x06cC1D4B927c0e584C542B21eE65F366b6B819C9" # market-data (#905), 기본 데모와 같은 받는 주소
logs="$COUNTERSIGN_HOME/logs"; pids="$COUNTERSIGN_HOME/hsk.pids"

case "${1:-}" in
  up)
    mkdir -p "$logs"; chmod 700 "$COUNTERSIGN_HOME"; : >"$pids"
    ("$tsx" "$root/packages/signer/src/main.ts" >"$logs/signer.log" 2>&1 & echo "$! signer" >>"$pids")
    for _ in $(seq 1 50); do [ -S "$COUNTERSIGN_HOME/signer.sock" ] && break; sleep 0.2; done
    [ -S "$COUNTERSIGN_HOME/signer.sock" ] || { echo "signer 시작 실패: $logs/signer.log" >&2; exit 1; }
    (COUNTERSIGN_SELLER_PAY_TO=$MARKET_PAY_TO COUNTERSIGN_SELLER_NAME=market-data COUNTERSIGN_SELLER_PORT=$PORT \
      COUNTERSIGN_SELLER_BOOKING_URL="http://127.0.0.1:$PORT" "$tsx" "$root/apps/seller/src/main.ts" >"$logs/market-data.log" 2>&1 &
      echo "$! market-data" >>"$pids")
    for _ in $(seq 1 50); do nc -z 127.0.0.1 $PORT 2>/dev/null && break; sleep 0.2; done
    nc -z 127.0.0.1 $PORT 2>/dev/null || { echo "판매처 시작 실패: $logs/market-data.log" >&2; exit 1; }
    cat "$logs/signer.log"
    echo "HSK 테스트넷 시장 분석 판매처: http://127.0.0.1:$PORT (결제 체인 133)"
    ;;
  pay)
    COUNTERSIGN_HSK_SELLER="http://127.0.0.1:$PORT" "$tsx" "$here/src/hsk-testnet-buyer.ts" pay "${2:-market-overview}"
    ;;
  reconcile)
    "$tsx" "$here/src/hsk-testnet-buyer.ts" reconcile
    ;;
  down)
    if [ -f "$pids" ]; then while read -r pid name; do kill "$pid" 2>/dev/null && echo "끔: $name"; done <"$pids"; fi
    rm -f "$pids"
    ;;
  *) echo "사용법: $0 up|pay [sku]|reconcile|down" >&2; exit 1 ;;
esac
