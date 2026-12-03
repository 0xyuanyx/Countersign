#!/usr/bin/env bash
# 체인 위 금고 한도 시연: 실제 HSP QA 결제(Ethereum Sepolia)에서 signer가 서명 직전에 HSK 테스트넷(133) SpendingVault를 확인한다.
#   apps/demo/vault-limit.sh up             # signer(테스트 에이전트 10번 계정, 금고 확인 켬) + 판매처(:7539)
#   apps/demo/vault-limit.sh pay [sku]      # 한 건 산다: travel-insurance-2d(2 USDC, 한도 안) | hotel-deposit(6 USDC, 1회 한도 5 초과)
#   apps/demo/vault-limit.sh reconcile      # 확인 중인 결제를 다시 확인 (finalized 뒤 증거 기록)
#   apps/demo/vault-limit.sh down
# 기본 데모·격리 데모와 상태 폴더(.countersign-vault)·포트·계정이 겹치지 않는다. 메인넷 키는 읽지 않는다.
# 지갑 정책(1회 20 USDC)보다 금고 한도(1회 5)가 좁아서, 6 USDC 주문은 지갑 대조는 통과하고 체인 위 금고에서 멈춘다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
tsx="$root/node_modules/.bin/tsx"
export COUNTERSIGN_HOME="${COUNTERSIGN_VAULT_HOME:-$root/.countersign-vault}"
export COUNTERSIGN_POLICY="$here/policy.vault.json"
export COUNTERSIGN_FIRST_ACCOUNT_INDEX=10
export COUNTERSIGN_PAY_CHAIN_ID=11155111
export COUNTERSIGN_HSP_MODE=mcp
export COUNTERSIGN_HSP_MCP_URL="https://mcp-qa.hashkeymerchant.com/"
export COUNTERSIGN_HSP_MERCHANT_NAME="${COUNTERSIGN_HSP_MERCHANT_NAME:-Countersign}"
export COUNTERSIGN_EVIDENCE_REGISTRY="${COUNTERSIGN_EVIDENCE_REGISTRY:-0xb811f8bD9C6D6987009f56bc4796fE794a744290}"
export COUNTERSIGN_EVIDENCE_CHAIN_ID=133
export COUNTERSIGN_VAULT_ADDRESS="${COUNTERSIGN_VAULT_ADDRESS:-0x62aeE9C85Ef57Be211fd535af3ed223aeb55897E}"
export COUNTERSIGN_VAULT_SINK="${COUNTERSIGN_VAULT_SINK:-0x000000000000000000000000000000000000dEaD}" # 금고 허용 목록에 있는 차감 주소
export COUNTERSIGN_VAULT_CHAIN_ID=133
PORT=7539
EXTRAS_PAY_TO="0xc93513b70992e33b10Da919BFaC14405DA8D07F7" # trip-extras (#904)
logs="$COUNTERSIGN_HOME/logs"; pids="$COUNTERSIGN_HOME/vault.pids"
case "${1:-}" in
  up)
    mkdir -p "$logs"; chmod 700 "$COUNTERSIGN_HOME"; : >"$pids"
    ("$tsx" "$root/packages/signer/src/main.ts" >"$logs/signer.log" 2>&1 & echo "$! signer" >>"$pids")
    for _ in $(seq 1 50); do [ -S "$COUNTERSIGN_HOME/signer.sock" ] && break; sleep 0.2; done
    [ -S "$COUNTERSIGN_HOME/signer.sock" ] || { echo "signer 시작 실패: $logs/signer.log" >&2; exit 1; }
    (COUNTERSIGN_SELLER_PAY_TO=$EXTRAS_PAY_TO COUNTERSIGN_SELLER_NAME=trip-extras COUNTERSIGN_SELLER_CATALOG=vault-demo COUNTERSIGN_SELLER_PORT=$PORT \
      COUNTERSIGN_SELLER_BOOKING_URL="http://127.0.0.1:$PORT" "$tsx" "$root/apps/seller/src/main.ts" >"$logs/seller.log" 2>&1 &
      echo "$! seller" >>"$pids")
    for _ in $(seq 1 50); do nc -z 127.0.0.1 $PORT 2>/dev/null && break; sleep 0.2; done
    nc -z 127.0.0.1 $PORT 2>/dev/null || { echo "판매처 시작 실패: $logs/seller.log" >&2; exit 1; }
    cat "$logs/signer.log"
    ;;
  pay)
    COUNTERSIGN_HSK_SELLER="http://127.0.0.1:$PORT" "$tsx" "$here/src/hsk-testnet-buyer.ts" pay "${2:-travel-insurance-2d}"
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
