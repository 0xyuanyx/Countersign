#!/usr/bin/env bash
# HSK 메인넷 따라 기록기: 테스트넷 EvidenceRegistry에 새 증거가 생기면 메인넷 EvidenceRegistry(0x32FB…1097)에도 같은 기록을 남긴다.
#   apps/demo/mainnet-mirror.sh start    # 켜기 (지금 사용자로, 배포 키 OURYN_DEPLOYER_KEY는 키체인에서 이 프로세스 안으로만)
#   apps/demo/mainnet-mirror.sh stop     # 끄기
#   apps/demo/mainnet-mirror.sh status
#   apps/demo/mainnet-mirror.sh logs
# isolate.sh up 때 COUNTERSIGN_MAINNET_MIRROR=1 이면 같이 켜지고, isolate.sh down 때 같이 꺼진다.
# signer·지갑 서버와 따로 도는 프로세스라 실패해도 결제에는 영향이 없다. 키 값은 출력하지 않는다.
# 배포 키는 원래 지금 사용자 키체인에 있다 (mirror-mainnet.sh와 같은 위치) → 새로 노출되는 곳은 없다.
# 인스펙터를 신호로 켜지 못하게 --disable-sigusr1로 띄운다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dir="${COUNTERSIGN_MIRROR_HOME:-$HOME/.config/countersign}"
pidf="$dir/mainnet-mirror.pid"; log="$dir/mainnet-mirror.log"
mkdir -p "$dir"; chmod 700 "$dir"

running() { [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; }
pids_of() { pgrep -u "$(id -u)" -f 'packages/signer/src/mainnet-mirror-main\.ts' || true; }

case "${1:-}" in
  start)
    p="$(pids_of | tr '\n' ' ')"; if [ -n "$p" ]; then echo "이미 켜짐 (pid $p)"; exit 0; fi
    cd "$root"
    # 목록(cd && …) 전체에 &를 붙이면 bash 서브셸 pid가 적힌다 → 명령 하나만 백그라운드로 (env·nohup은 exec라 pid = node)
    env -u OURYN_DEV_MNEMONIC COUNTERSIGN_MAINNET_MIRROR=1 COUNTERSIGN_MIRROR_HOME="$dir" \
      nohup node --disable-sigusr1 --import tsx packages/signer/src/mainnet-mirror-main.ts >>"$log" 2>&1 &
    echo $! >"$pidf"
    sleep 4
    if running; then echo "메인넷 따라 기록기 켬 (pid $(cat "$pidf")), 로그 $log"; tail -n 3 "$log"
    else echo "시작 실패:" >&2; tail -n 5 "$log" >&2; rm -f "$pidf"; exit 1; fi
    ;;
  stop)
    if running; then kill "$(cat "$pidf")" && echo "끔: mainnet-mirror"; else echo "꺼져 있음"; fi
    rm -f "$pidf"
    # 예전 start가 pid 파일에 bash 서브셸을 적던 때 남은 기록기도 끈다 (이 사용자 프로세스만)
    pkill -u "$(id -u)" -f 'packages/signer/src/mainnet-mirror-main\.ts' 2>/dev/null && echo "끔: 남아 있던 기록기 node" || true
    ;;
  status) p="$(pids_of | tr '\n' ' ')"; if [ -n "$p" ]; then echo "켜짐 (pid $p)"; else echo "꺼짐"; fi ;;
  logs) tail -n "${2:-40}" "$log" ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
