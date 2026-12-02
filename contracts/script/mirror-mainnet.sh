#!/usr/bin/env bash
# 테스트넷 EvidenceRegistry에 남은 증거를 HSK 메인넷 EvidenceRegistry에 그대로 다시 기록한다 (일회용, 다시 돌려도 됨).
# 사용법:
#   script/mirror-mainnet.sh <메인넷 레지스트리 주소>               # 시뮬레이션만 (전송 안 함)
#   script/mirror-mainnet.sh <메인넷 레지스트리 주소> --broadcast   # ← 태민만 실행
# 원본: HSK 테스트넷(133) 0xb811f8bD9C6D6987009f56bc4796fE794a744290 (MIRROR_SOURCE로 바꿀 수 있음)
# 메인넷 키는 이 명령이 도는 동안에만 환경변수로 쓰고, 화면에 출력하지 않는다. 상시 signer에는 넣지 않는다.
set -euo pipefail
cd "$(dirname "$0")/.."
registry="${1:-}"; shift || true
[[ "$registry" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "메인넷 레지스트리 주소를 첫 인자로" >&2; exit 1; }
source_registry="${MIRROR_SOURCE:-0xb811f8bD9C6D6987009f56bc4796fE794a744290}"
explorer="${MIRROR_SOURCE_EXPLORER:-https://testnet-explorer.hskchain.net}"

# 테스트넷 레지스트리로 간 성공 거래의 입력값을 오래된 순으로 모은다
calls="$(python3 -I - "$explorer" "$source_registry" <<'PY'
import json, sys, urllib.request, urllib.parse
explorer, reg = sys.argv[1], sys.argv[2].lower()
items, params = [], None
while True:
    url = f"{explorer}/api/v2/addresses/{reg}/transactions"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "countersign-mirror", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.load(r)
    items += d.get("items", [])
    params = d.get("next_page_params")
    if not params:
        break
ok = [i for i in items
      if i.get("status") == "ok" and (i.get("to") or {}).get("hash", "").lower() == reg
      and i.get("method") in ("record", "registerAgent")]
ok.sort(key=lambda i: (int(i.get("block_number") or i.get("block") or 0), int(i.get("position") or 0)))
print(",".join(i["raw_input"] for i in ok))
PY
)"
[[ -n "$calls" ]] || { echo "옮길 기록이 없음" >&2; exit 1; }
echo "테스트넷 호출 $(tr ',' '\n' <<<"$calls" | wc -l | tr -d ' ')개 → 메인넷 $registry" >&2

kc() { security find-generic-password -a "$USER" -s "$1" -w 2>/dev/null; }
unset OURYN_DEV_MNEMONIC OURYN_DEPLOYER_KEY
OURYN_DEPLOYER_KEY="$(kc OURYN_DEPLOYER_KEY)"
[[ -n "$OURYN_DEPLOYER_KEY" ]] || { echo "키체인에서 OURYN_DEPLOYER_KEY를 못 찾음" >&2; exit 1; }
export OURYN_DEPLOYER_KEY MIRROR_REGISTRY="$registry" MIRROR_CALLS="$calls"
exec forge script script/Mirror.s.sol:Mirror --rpc-url hsk_mainnet --slow "$@"
