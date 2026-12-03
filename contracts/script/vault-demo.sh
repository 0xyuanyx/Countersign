#!/usr/bin/env bash
# 한도 금고 테스트넷 시연 (HSK 테스트넷 133 기본). 메인넷에서는 쓰지 않는다.
# 사용법:
#   script/vault-demo.sh                 # 시뮬레이션만
#   script/vault-demo.sh --broadcast     # 배포·검증 + 정상 지출 1건 + 한도 초과로 거부되는 지출 1건
# 키(OURYN_DEV_MNEMONIC)는 맥 키체인에서 이 프로세스 환경변수로만 읽고 화면에 출력하지 않는다.
# 거부 트랜잭션은 cast가 보내는데, 니모닉을 명령줄 인자로 넘기지 않으려고 권한 600 임시 파일을 쓰고 끝나면 지운다.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
rpc=hsk_testnet
explorer=https://testnet-explorer.hskchain.net
unset OURYN_DEPLOYER_KEY
export OURYN_DEV_MNEMONIC="$(security find-generic-password -a "$USER" -s OURYN_DEV_MNEMONIC -w 2>/dev/null || true)"
[[ -n "$OURYN_DEV_MNEMONIC" ]] || { echo "키체인에 OURYN_DEV_MNEMONIC 없음 (격리 모드라면 unseal 필요)" >&2; exit 1; }
export VAULT_SELLER="${VAULT_SELLER:-0x000000000000000000000000000000000000dEaD}"

if [[ "${1:-}" != "--broadcast" ]]; then
  exec forge script script/DeployVault.s.sol:DeployVault --rpc-url "$rpc"
fi

forge script script/DeployVault.s.sol:DeployVault --rpc-url "$rpc" --broadcast \
  --verify --verifier blockscout --verifier-url "$explorer/api/"

run=broadcast/DeployVault.s.sol/133/run-latest.json
vault=$(jq -r '[.transactions[] | select(.contractName=="SpendingVault" and .transactionType=="CREATE")][0].contractAddress' "$run")
usd=$(jq -r '[.transactions[] | select(.contractName=="TestUSD" and .transactionType=="CREATE")][0].contractAddress' "$run")
echo "SpendingVault $explorer/address/$vault"
echo "TestUSD       $explorer/address/$usd"

# 한도 초과 지출: 1회 한도 5 tUSD인데 8 tUSD. 가스 한도를 직접 줘서 예측 단계에서 막히지 않고 체인에 실패 기록이 남게 한다.
mf=$(mktemp); chmod 600 "$mf"; trap 'rm -f "$mf"' EXIT
printf '%s' "$OURYN_DEV_MNEMONIC" > "$mf"
out=$(cast send "$vault" "spend(address,uint256)" "$VAULT_SELLER" 8000000 \
  --mnemonic "$mf" --mnemonic-index 10 --gas-limit 120000 --rpc-url "$rpc" --async 2>&1 || true)
rm -f "$mf"
tx=$(printf '%s' "$out" | grep -oE '0x[0-9a-fA-F]{64}' | head -1 || true)
[[ -n "$tx" ]] || { echo "거부 트랜잭션 전송 실패" >&2; printf '%s\n' "$out" | grep -viE 'mnemonic|private' >&2; exit 1; }
status=$(cast receipt "$tx" status --confirmations 1 --rpc-url "$rpc")
echo "over-limit spend tx $explorer/tx/$tx (status $status, 0이면 거부)"
