import { CHAIN_NAME, CODE_TEXT, chainIds, type Agent, type HistoryEntry } from "../api.js";
import { app } from "../app.js";
import { esc, ic } from "../ui.js";

export function tabs(active: "home" | "activity" | "policy" | "settings"): string {
  const t = (key: typeof active, label: string, icon: string, badge = false) =>
    `<a class="tab" href="#/${key}" ${active === key ? 'aria-current="page"' : ""}>${icon}${badge ? '<span class="badge" aria-label="새 요청"></span>' : ""}${label}</a>`;
  return `<nav class="tabs" aria-label="탭">
    ${t("home", "홈", ic.home(), app.data.requests.length > 0)}
    ${t("activity", "내역", ic.list())}
    ${t("policy", "정책", ic.sliders())}
    ${t("settings", "설정", ic.gear())}
  </nav>`;
}

export function paymentStatusChip(): string {
  const status = app.paymentStatus;
  const state = status?.state;
  const testnet = status?.chainId === 11155111 || status?.chainId === 133;
  // 가짜 데모(설치 없이 보기)는 지갑 서버·HSP가 없다 → 데모라고만
  if (app.api?.mock) return `<span class="chip-net demo" role="status" data-payment-status>데모 모드</span>`;
  const label = state === "ready" ? (testnet ? "테스트넷 결제" : "HSP 결제")
    : state === "mock" ? "모의 결제"
      : state === "ip_blocked" ? "HSP 연결 차단"
        : state === "unavailable" ? "HSP 연결 실패"
          : state === "offline" ? "지갑 서버 끊김"
            // 결제 상태를 알려 주지 않는 예전 지갑 서버: 예전처럼 체인 이름
            : state === "unsupported" ? esc(chainShort(chainIds(app.data.policy)[0]) || "—") : "확인 중";
  return `<span class="chip-net${state === "mock" ? " demo" : ""}" role="status" data-payment-status>${label}</span>`;
}

export function paymentStatusNotice(): string {
  const state = app.paymentStatus?.state;
  if (state === "ip_blocked") return '<p class="t13" style="margin-top:8px;color:var(--bad-text)">HSP가 결제 서버 접속을 막았어요(403). 결제 서버의 공인 IP를 HSP 허용 목록에 등록해 주세요.</p>';
  return "";
}

export function offlineBanner(): string {
  const d = app.data;
  if (!d.offline) return "";
  if (d.authFailed) return `<div class="banner-off" role="status">${ic.wifiOff()}<span>주인 토큰이 바뀌었어요 · 홈에서 다시 매칭해 주세요</span></div>`;
  return `<div class="banner-off" role="status">${ic.wifiOff()}<span>${esc(d.offline)}. 다시 닿으면 바로 새로 고쳐요</span></div>`;
}

/**
 * 에이전트가 쓴 설명(고른 이유·비교 근거). 출처를 밝히고, 지갑이 믿는 근거가 아니라는 걸 같이 적는다.
 * 글은 그대로 이스케이프해서 보여 준다 (에이전트·판매자가 넣은 문구라 HTML·지시문으로 쓰지 않음)
 */
export function agentNote(text: string | undefined, agent?: string): string {
  const t = (text ?? "").trim().slice(0, 500);
  if (!t) return "";
  return `<section class="agent-note" aria-label="에이전트 설명">
    <span class="t12 dim">에이전트 설명${agent ? ` · ${esc(agent)}` : ""}</span>
    <p class="t14" style="margin:6px 0 0;line-height:21px;white-space:pre-wrap">${esc(t)}</p>
    <span class="t12 dim" style="margin-top:6px;display:block">에이전트가 쓴 글이에요 · 지갑은 이 글이 아니라 청구서를 대조해요</span>
  </section>`;
}

/** 상단 칩용 짧은 이름 */
export function chainShort(id?: number): string {
  return id === 11155111 ? "Sepolia" : chainName(id);
}

export function chainName(id?: number): string {
  return id === undefined ? "" : (CHAIN_NAME[id] ?? `체인 ${id}`);
}

/** 검사 칸 값: 체인은 번호 대신 이름 (11155111 → Ethereum Sepolia) */
export function checkValue(field: string, v: string): string {
  if (field === "chain" && /^\d+$/.test(v.trim())) return chainName(Number(v));
  // 만료: unix초 → 시:분:초 (1796057126 < 만료 ≤ 1796060726 → 16:45:26 < 만료 ≤ 17:45:26)
  if (field === "expiry") return v.replace(/\b1\d{9}\b/g, (x) => new Date(Number(x) * 1000).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }));
  return v;
}

/** 진짜 HSP: 돈은 안전하게 들어갔고(payment-safe, 판매자는 이때 물건을 줌) 블록 확정만 남은 결제 */
export function isSafe(e: HistoryEntry): boolean {
  return e.status === "confirming" && e.hsp_status === "payment-safe";
}
/** 실제로 나간 돈 = 결제 금액 + 네트워크 수수료. 결제됨·안전한 결제만 (출금 제외) */
export function spentOf(e: HistoryEntry): number {
  if (e.kind === "withdraw" || !(e.status === "paid" || isSafe(e))) return 0;
  return Number(e.amount ?? 0) + Number(e.network_fee ?? 0);
}
/** 네트워크 수수료 한 줄 (있을 때만) */
export function feeLine(e: HistoryEntry): string {
  if (!e.network_fee || !Number(e.network_fee)) return "";
  const total = (Number(e.amount ?? 0) + Number(e.network_fee)).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `<p class="dim t13" style="margin-top:4px">네트워크 수수료 ${esc(e.network_fee)} USDC · 모두 ${esc(total)} USDC</p>`;
}

/** 내역 한 줄의 짧은 설명 */
export function shortReason(e: HistoryEntry): string {
  if (e.kind === "withdraw") return "주인 계정으로 출금";
  if (e.status === "paid") return e.purpose ?? "결제";
  if (e.status === "pending") return "결제 전에 물어보는 중";
  if (e.simulated && e.status === "confirming") return "모의 결제 확인 중";
  if (isSafe(e)) return "결제 안전 · 확정 기다리는 중";
  if (e.status === "confirming") return e.code === "PAYMENT_UNCONFIRMED" ? "결제 확인이 끊겨서 다시 확인하는 중" : "결제 확인 중";
  if (e.status === "failed") return "HSP 단계에서 실패 · 돈은 안 나감";
  if (e.code === "OVER_LIMIT" && e.reason) return e.reason;
  return CODE_TEXT[e.code ?? ""]?.short ?? e.reason ?? "거절됨";
}

/** 내역 한 줄의 제목 */
export function entryTitle(e: HistoryEntry): string {
  return e.kind === "withdraw" ? "출금" : (e.seller ?? "알 수 없는 판매자");
}

export function statusWord(e: HistoryEntry): string {
  if (e.kind === "withdraw") return e.status === "confirming" ? "출금 확인 중" : e.status === "failed" ? "출금 실패" : "출금";
  if (e.simulated && e.status === "paid") return "모의 결제 완료";
  if (e.simulated && e.status === "confirming") return "모의 확인 중";
  if (isSafe(e)) return "안전 · 확정 중";
  return { paid: "결제됨", rejected: "거절", pending: "확인 대기", failed: "실패", confirming: "확인 중" }[e.status];
}

/**
 * 에이전트가 실제로 붙었는지. 연결 주소를 만들기만 하면 서버는 connected=true라서, 한 번이라도 활동(결제 시도)이
 * 있어야 "연결됨"이라고 한다. 그 전에는 "연결 기다리는 중".
 */
export function attached(a: Agent): boolean {
  return a.connected && !!(a.attached_at ?? a.last_seen_at ?? a.last_activity_at);
}
export function agentState(a: Agent): string {
  if (!a.connected) return "연결 끊김";
  if (a.paused) return "멈춤";
  return attached(a) ? "연결됨" : "연결 기다리는 중";
}

/**
 * 추천 작업이 맡긴 글 끝에 붙이는 판매처 목록("이용할 수 있는 에이전트·판매처: … 고용·구매 방법이 있어.")은
 * 에이전트에게 보내는 원문에만 두고, 화면에는 사람이 쓴 문장과 "판매처 N곳" 수만 보여 준다.
 */
const DIRECTORY_MARK = "이용할 수 있는 에이전트·판매처:";
export function taskShown(text: string): { text: string; sellers: number } {
  const i = text.indexOf(DIRECTORY_MARK);
  if (i < 0) return { text, sellers: 0 };
  const sellers = (text.slice(i).match(/https?:\/\//g) ?? []).length;
  return { text: text.slice(0, i).trim() || text, sellers };
}
export const taskText = (text: string): string => taskShown(text).text;
/** "판매처 4곳 사용 가능" 한 줄 (목록이 없으면 빈 글) */
export function sellersLine(text: string): string {
  const n = taskShown(text).sellers;
  return n ? `<span class="t12 dim task-sellers">에이전트·판매처 ${n}곳 사용 가능</span>` : "";
}
