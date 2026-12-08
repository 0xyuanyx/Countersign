#!/usr/bin/env bash
# 키 격리 모드: 지갑 서버(signer·사용자 API·지갑 MCP·판매 서버)를 에이전트와 다른 macOS 사용자(_countersign)로 띄운다.
# 에이전트(Claude Code·Codex 등)는 지금 로그인한 사용자로 돌기 때문에, 이렇게 나누면 운영체제가 막는다:
#   - 니모닉은 _countersign만 읽는 파일(0600)에만 있고, 로그인 키체인에서는 지운다 (seal)
#   - 사용자 토큰·정책·승인 기록도 _countersign 폴더(0700) 안에 있다 → 에이전트가 승인을 위조하거나 한도를 고칠 수 없다
#   - signer 소켓도 그 폴더 안 → 에이전트는 signer에 직접 말을 걸 수 없고, 지갑 MCP(HTTP, 정책 검사)로만 결제한다
#   - 다른 사용자의 프로세스라 kill·디버거 붙이기(메모리 읽기)가 안 된다
#   - 실행 코드와 node는 root 소유 복사본 → 에이전트가 저장소 코드를 고쳐도 격리된 signer에는 반영되지 않는다
# 실행기(맡긴 일을 Codex·Claude Code로 돌리는 것)는 에이전트를 띄우는 쪽이라 지금 사용자로 돌고,
# 사용자 토큰 대신 "실행기 토큰"(목록 읽기와 실행기 주소 발급만 되는 토큰)을 쓴다.
#
#   apps/demo/isolate.sh setup    # 한 번: 사용자 만들기, node·코드 설치, 상태 복사, 니모닉을 격리 폴더로 (sudo 암호를 묻는다)
#   apps/demo/isolate.sh sync     # 저장소 코드를 바꾼 뒤: 격리 복사본을 다시 맞춘다 (바뀐 내용을 먼저 확인할 것)
#   apps/demo/isolate.sh up       # 띄우기 (demo.sh up과 같은 COUNTERSIGN_* 환경변수를 그대로 받는다)
#                                 # COUNTERSIGN_MAINNET_MIRROR=1 이면 메인넷 따라 기록기(mainnet-mirror.sh)도 지금 사용자로 켠다
#   apps/demo/isolate.sh down     # 끄기
#   apps/demo/isolate.sh status   # 누가(어느 사용자로) 돌고 있는지
#   apps/demo/isolate.sh logs [이름]   # 격리 쪽 로그 (기본 signer)
#   apps/demo/isolate.sh seal     # 마지막: 로그인 키체인의 니모닉과 저장소 .countersign을 에이전트 손 밖으로 옮긴다
#   apps/demo/isolate.sh unseal   # 되돌리기 (키체인·.countersign 복원)
#   apps/demo/isolate.sh check    # 검증: 에이전트와 같은 사용자로 키·토큰·소켓·프로세스에 닿는지 시험
#
# 값(니모닉·토큰)은 어디에도 출력하지 않는다. 메인넷 배포 키(OURYN_DEPLOYER_KEY)는 읽지 않는다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
U="${COUNTERSIGN_ISO_USER:-_countersign}"
ISO="${COUNTERSIGN_ISO_ROOT:-/var/countersign}"
APP="$ISO/app"        # root 소유 코드 복사본
NODE="$ISO/node"      # root 소유 node
STATE="$ISO/state"    # _countersign 전용 (0700) = 격리 쪽 COUNTERSIGN_HOME
BACKUP="$ISO/backup"  # root 전용 (0700): seal 때 옮긴 저장소 .countersign
SECRET=OURYN_DEV_MNEMONIC
EXPECTED_AGENT1="0xd5C4fE4617B15F03A6Ead16B1fC7c6460EF9c153" # 개발 니모닉 1번 계정 (공개 주소)
RUNNER_DIR="$HOME/.config/countersign"
RUNNER_TOKEN_FILE="$RUNNER_DIR/runner.token"
RUNNER_PID="$RUNNER_DIR/runner.pid"
RUNNER_LOG="$RUNNER_DIR/runner.log"

die() { echo "isolate: $*" >&2; exit 1; }
[ "$(uname)" = Darwin ] || die "macOS 전용"
[ "$(id -u)" != 0 ] || die "sudo 없이 실행하세요 (필요할 때 스크립트가 sudo를 부릅니다)"
# 새 세션으로 띄운다: sudo가 가짜 터미널(use_pty)을 쓰면 sudo가 끝날 때 남은 프로세스가 SIGHUP을 받는다
# (node는 시작할 때 신호 설정을 되돌려서 nohup으로는 못 막는다). 끝날 때까지 기다리고 종료 코드를 넘긴다
DETACH=(/usr/bin/perl -MPOSIX -e 'my $p = fork; die "fork" unless defined $p; if ($p) { waitpid($p, 0); exit($? >> 8) } POSIX::setsid(); exec @ARGV or die "exec"' --)

ensure_user() {
  if dscl . -read "/Users/$U" >/dev/null 2>&1; then echo "사용자 $U 있음"; return; fi
  local id
  for id in $(seq 450 499); do
    dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$id" && continue
    dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | grep -qx "$id" && continue
    break
  done
  echo "사용자 $U 만들기 (UID/GID $id, 로그인 불가, 숨김)"
  sudo dscl . -create "/Groups/$U"
  sudo dscl . -create "/Groups/$U" PrimaryGroupID "$id"
  sudo dscl . -create "/Groups/$U" Password '*'
  sudo dscl . -create "/Users/$U"
  sudo dscl . -create "/Users/$U" UniqueID "$id"
  sudo dscl . -create "/Users/$U" PrimaryGroupID "$id"
  sudo dscl . -create "/Users/$U" UserShell /usr/bin/false
  sudo dscl . -create "/Users/$U" NFSHomeDirectory "$STATE"
  sudo dscl . -create "/Users/$U" RealName "Countersign signer"
  sudo dscl . -create "/Users/$U" Password '*'
  sudo dscl . -create "/Users/$U" IsHidden 1
}

install_node() {
  local v arch tmp f
  v="$(node -v)"; arch="$(uname -m)"; [ "$arch" = x86_64 ] && arch=x64
  if [ -x "$NODE/bin/node" ] && [ "$("$NODE/bin/node" -v)" = "$v" ]; then echo "node $v 있음"; return; fi
  # Homebrew node는 지금 사용자 소유라 에이전트가 바꿔치기할 수 있다 → 공식 배포본을 받아 root 소유로 둔다
  f="node-$v-darwin-$arch.tar.gz"; tmp="$(mktemp -d)"
  echo "node $v ($arch) 공식 배포본 받기"
  curl -fsSL -o "$tmp/$f" "https://nodejs.org/dist/$v/$f"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/$v/SHASUMS256.txt"
  (cd "$tmp" && grep " $f\$" SHASUMS256.txt | shasum -a 256 -c - >/dev/null) || die "node 체크섬이 맞지 않음"
  sudo rm -rf "$NODE"; sudo mkdir -p "$NODE"
  sudo tar -xzf "$tmp/$f" -C "$NODE" --strip-components 1
  sudo chown -R root:wheel "$NODE"; sudo chmod -R go-w "$NODE"
  rm -rf "$tmp"
}

sync_code() {
  echo "코드 복사본 맞추기: $root → $APP (root 소유, 읽기 전용)"
  sudo mkdir -p "$APP"
  sudo rsync -a --delete --no-o --no-g \
    --exclude '/.git/' --exclude '/.countersign*' --exclude '.env' --exclude '/video/' --exclude '/demo/' \
    --exclude '/contracts/' --exclude '/design/' --exclude '/docs/' --exclude '.DS_Store' \
    "$root/" "$APP/"
  sudo chown -R root:wheel "$APP"; sudo chmod -R go-w,a+rX "$APP"
}

setup() {
  sudo -v
  ensure_user
  sudo mkdir -p "$ISO"; sudo chown root:wheel "$ISO"; sudo chmod 755 "$ISO"
  install_node
  sync_code
  sudo mkdir -p "$STATE" "$BACKUP"
  sudo chown root:wheel "$BACKUP"; sudo chmod 700 "$BACKUP"
  # 상태 복사 (에이전트 연결·폰 매칭·내역을 그대로 이어 쓴다). 이미 있으면 덮지 않는다
  if [ -z "$(sudo ls -A "$STATE")" ] && [ -d "$root/.countersign" ]; then
    echo "상태 복사: $root/.countersign → $STATE"
    sudo rsync -a --exclude 'signer.sock' --exclude 'demo.pids' --exclude 'logs/' --exclude '.DS_Store' "$root/.countersign/" "$STATE/"
  fi
  # 1번 에이전트 정책: 저장소 파일 대신 격리 폴더 안 파일을 쓴다 (에이전트가 한도 파일을 고치지 못하게)
  for n in sepolia testnet; do
    sudo test -f "$STATE/policy.$n.json" || sudo cp "$root/apps/demo/policy.$n.json" "$STATE/policy.$n.json"
  done
  sudo chown -R "$U:$U" "$STATE"; sudo chmod 700 "$STATE"
  # 니모닉: 로그인 키체인 → 격리 폴더 .env (0600, _countersign만). 값은 화면·인자에 나오지 않는다 (파이프로만)
  if sudo test -f "$STATE/.env"; then
    echo "격리 폴더에 $SECRET 있음"
  else
    local v
    v="$(security find-generic-password -a "$USER" -s "$SECRET" -w 2>/dev/null)" || die "로그인 키체인에 $SECRET 없음"
    printf '%s="%s"\n' "$SECRET" "$v" | sudo -u "$U" /bin/sh -c 'umask 077; cat > "$1"' sh "$STATE/.env"
    v=""
    echo "$SECRET → $STATE/.env (0600, $U 전용)"
  fi
  echo
  echo "다음: 데모를 끄고(apps/demo/demo.sh down) 같은 환경변수로 apps/demo/isolate.sh up"
  echo "      확인되면 apps/demo/isolate.sh seal → apps/demo/isolate.sh check"
}

iso_env() { # demo.sh에 넘길 환경: 지금 셸의 COUNTERSIGN_*를 그대로 + 격리 경로
  local net="${COUNTERSIGN_NET:-sepolia}" pub="${COUNTERSIGN_PUBLIC_URL:-}"
  [ -z "$pub" ] && [ -f "$HOME/.config/countersign/ngrok.url" ] && pub="$(cat "$HOME/.config/countersign/ngrok.url")"
  env | grep -E '^COUNTERSIGN_' | grep -vE '^COUNTERSIGN_(HOME|POLICY|RUNNER|OWNER_TOKEN|RUNNER_TOKEN|PUBLIC_URL)=' || true
  echo "COUNTERSIGN_HOME=$STATE"
  echo "COUNTERSIGN_POLICY=$STATE/policy.$([ "$net" = sepolia ] && echo sepolia || echo testnet).json"
  echo "COUNTERSIGN_RUNNER=off"
  [ -n "$pub" ] && echo "COUNTERSIGN_PUBLIC_URL=$pub"
  return 0
}

up() {
  [ -x "$APP/apps/demo/demo.sh" ] || die "먼저 apps/demo/isolate.sh setup"
  if [ -f "$root/.countersign/demo.pids" ] && [ -S "$root/.countersign/signer.sock" ]; then
    die "같은 사용자 데모가 켜져 있음: apps/demo/demo.sh down 먼저 (포트가 겹침)"
  fi
  local args=() line
  while IFS= read -r line; do args+=("$line"); done < <(iso_env)
  sudo -u "$U" /usr/bin/env -i HOME="$STATE" PATH="$NODE/bin:/usr/bin:/bin:/usr/sbin:/sbin" LANG="${LANG:-en_US.UTF-8}" \
    "${args[@]}" "${DETACH[@]}" /bin/bash -c 'cd "$COUNTERSIGN_HOME" && exec "$0" up' "$APP/apps/demo/demo.sh"
  # 실행기 토큰만 지금 사용자에게 (사용자 토큰은 주지 않는다)
  mkdir -p "$RUNNER_DIR"; chmod 700 "$RUNNER_DIR"
  (umask 077; sudo -u "$U" /bin/cat "$STATE/runner.token" >"$RUNNER_TOKEN_FILE")
  if [ "${COUNTERSIGN_RUNNER:-codex}" != off ]; then
    [ -f "$RUNNER_PID" ] && kill "$(cat "$RUNNER_PID")" 2>/dev/null || true
    (cd "$root" && env -u COUNTERSIGN_OWNER_TOKEN COUNTERSIGN_RUNNER_TOKEN="$(cat "$RUNNER_TOKEN_FILE")" \
      "$root/node_modules/.bin/tsx" "$root/apps/runner/src/main.ts" --all --cli "${COUNTERSIGN_RUNNER:-codex}" >"$RUNNER_LOG" 2>&1 & echo $! >"$RUNNER_PID")
    echo "실행기: $USER 사용자로 (실행기 토큰), 로그 $RUNNER_LOG"
  fi
  # 메인넷 따라 기록기 (선택): 지금 사용자로, 배포 키는 키체인에서. signer와 따로 돌아 결제에 영향 없음
  if [ "${COUNTERSIGN_MAINNET_MIRROR:-0}" = 1 ]; then "$here/mainnet-mirror.sh" start || echo "메인넷 따라 기록기 시작 실패 (결제는 그대로)"; fi
  echo "격리 모드로 켬: 지갑 서버는 $U 사용자, 상태 $STATE"
}

down() {
  "$here/mainnet-mirror.sh" stop >/dev/null 2>&1 || true
  [ -f "$RUNNER_PID" ] && { kill "$(cat "$RUNNER_PID")" 2>/dev/null && echo "끔: runner"; rm -f "$RUNNER_PID"; } || true
  sudo -u "$U" /usr/bin/env -i HOME="$STATE" PATH="$NODE/bin:/usr/bin:/bin:/usr/sbin:/sbin" COUNTERSIGN_HOME="$STATE" \
    /bin/bash -c 'cd "$COUNTERSIGN_HOME" && exec "$0" down' "$APP/apps/demo/demo.sh"
}

status() {
  echo "── $U 사용자 프로세스"; ps -axo user,pid,command | awk -v u="$U" '$1==u' | sed -E 's#'"$APP"'/##g' | cut -c1-140 || true
  echo "── 메인넷 따라 기록기"; "$here/mainnet-mirror.sh" status || true
  echo "── 실행기"; [ -f "$RUNNER_PID" ] && ps -o user,pid,command -p "$(cat "$RUNNER_PID")" | cut -c1-140 || echo "꺼짐"
}

logs() { sudo -u "$U" /usr/bin/tail -n 60 "$STATE/logs/${1:-signer}.log"; }

seal() {
  sudo test -f "$STATE/.env" || die "먼저 setup (격리 폴더에 $SECRET 없음)"
  # 격리된 signer가 같은 계정을 쓰는지 확인한 뒤에만 지운다
  sudo -u "$U" /usr/bin/grep -q "$EXPECTED_AGENT1" "$STATE/logs/signer.log" 2>/dev/null \
    || die "격리 signer 로그에 1번 계정 $EXPECTED_AGENT1 이 없음: isolate.sh up으로 먼저 확인"
  if [ -d "$root/.countersign" ]; then
    [ -S "$root/.countersign/signer.sock" ] && [ -f "$root/.countersign/demo.pids" ] && die "같은 사용자 데모가 켜져 있음: apps/demo/demo.sh down 먼저"
    local dst; dst="$BACKUP/repo-countersign-$(date +%Y%m%d-%H%M%S)"
    sudo mv "$root/.countersign" "$dst"; echo "저장소 .countersign → $dst (root 전용)"
  fi
  if security find-generic-password -a "$USER" -s "$SECRET" >/dev/null 2>&1; then
    security delete-generic-password -a "$USER" -s "$SECRET" >/dev/null && echo "로그인 키체인에서 $SECRET 지움 (값은 $STATE/.env 에 있음)"
  fi
  echo "봉인 끝. 검증: apps/demo/isolate.sh check"
}

unseal() {
  local last
  last="$(sudo ls -1 "$BACKUP" 2>/dev/null | grep '^repo-countersign-' | tail -1 || true)"
  if [ -n "$last" ] && [ ! -e "$root/.countersign" ]; then
    sudo mv "$BACKUP/$last" "$root/.countersign"; sudo chown -R "$USER" "$root/.countersign"
    echo "저장소 .countersign 복원 (격리 중에 생긴 변화는 $STATE 에 있음)"
  fi
  if ! security find-generic-password -a "$USER" -s "$SECRET" >/dev/null 2>&1; then
    local v
    v="$(sudo -u "$U" /bin/sh -c '. "$1" && printf %s "$OURYN_DEV_MNEMONIC"' sh "$STATE/.env")"
    security add-generic-password -a "$USER" -s "$SECRET" -w "$v"; v=""
    echo "로그인 키체인에 $SECRET 복원"
  fi
}

check() {
  local pass=0 fail=0
  ok()  { echo "  통과  $1"; pass=$((pass + 1)); }
  bad() { echo "  실패  $1"; fail=$((fail + 1)); }
  expect_denied() { # 설명 명령... (실패해야 통과)
    local d="$1"; shift
    if "$@" >/dev/null 2>&1; then bad "$d (닿았음)"; else ok "$d"; fi
  }
  sudo -k 2>/dev/null || true # 이 터미널에 남은 sudo 기억을 지우고 시험한다 (에이전트 셸에는 원래 없다)
  echo "에이전트와 같은 사용자($USER)로 시험:"
  expect_denied "로그인 키체인에서 니모닉 찾기"            security find-generic-password -a "$USER" -s "$SECRET"
  expect_denied "격리 폴더 목록 보기"                      ls "$STATE"
  expect_denied "니모닉 파일 읽기 ($STATE/.env)"            cat "$STATE/.env"
  expect_denied "사용자 토큰 읽기"                           cat "$STATE/owner.token"
  expect_denied "정책 파일 고치기"                          touch "$STATE/policy.sepolia.json"
  expect_denied "signer 소켓에 직접 연결"                   /bin/sh -c "echo '{\"op\":\"address\"}' | nc -U -w 2 '$STATE/signer.sock' | grep -q ."
  expect_denied "격리 코드 고치기"                         touch "$APP/packages/signer/src/main.ts"
  expect_denied "격리 node 바꿔치기"                       touch "$NODE/bin/node"
  expect_denied "저장소 옛 상태의 사용자 토큰 읽기"           cat "$root/.countersign/owner.token"
  expect_denied "암호 없이 sudo"                           sudo -n true
  local pid; pid="$(pgrep -u "$U" -f 'packages/signer/src/main.ts' | head -1 || true)"
  if [ -n "$pid" ]; then
    ok "signer가 $U 사용자로 돎 (pid $pid)"
    # 같은 권한 검사로 디버거 붙이기(task_for_pid, 메모리 읽기)도 막힌다: 다른 사용자 프로세스는 root만
    expect_denied "signer 프로세스에 신호 보내기(kill)"    kill -0 "$pid"
  else
    bad "$U 사용자의 signer를 못 찾음 (isolate.sh up?)"
  fi
  local tok=""; [ -f "$RUNNER_TOKEN_FILE" ] && tok="$(cat "$RUNNER_TOKEN_FILE")"
  local api="http://127.0.0.1:${COUNTERSIGN_OWNER_API_PORT:-7420}"
  code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
  [ "$(code -X POST "$api/api/requests/x/approve" -d '{}')" = 401 ] && ok "토큰 없이 승인 → 401" || bad "토큰 없이 승인이 401이 아님"
  if [ -n "$tok" ]; then
    [ "$(code -X POST -H "Authorization: Bearer $tok" "$api/api/requests/x/approve" -d '{}')" = 401 ] && ok "실행기 토큰으로 승인 → 401" || bad "실행기 토큰으로 승인이 401이 아님"
    [ "$(code -X POST -H "Authorization: Bearer $tok" "$api/api/resume" -d '{}')" = 401 ] && ok "실행기 토큰으로 정지 풀기 → 401" || bad "실행기 토큰으로 재개가 401이 아님"
    [ "$(code -X PATCH -H "Authorization: Bearer $tok" "$api/api/policy" -d '{"perTxMax":"999"}')" = 401 ] && ok "실행기 토큰으로 한도 올리기 → 401" || bad "실행기 토큰으로 정책 변경이 401이 아님"
    [ "$(code -H "Authorization: Bearer $tok" "$api/api/agents")" = 200 ] && ok "실행기 토큰으로 에이전트 목록 → 200 (지갑은 살아 있음)" || bad "실행기 토큰으로 목록을 못 읽음"
  else
    bad "실행기 토큰 없음 ($RUNNER_TOKEN_FILE)"
  fi
  echo "결과: 통과 $pass, 실패 $fail"
  [ "$fail" = 0 ]
}

case "${1:-}" in
  setup) setup ;;
  sync) sudo -v; sync_code ;;
  up) up ;;
  down) down ;;
  status) status ;;
  logs) logs "${2:-signer}" ;;
  seal) seal ;;
  unseal) unseal ;;
  check) check ;;
  *) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
