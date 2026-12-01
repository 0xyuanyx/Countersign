// 맡길 일 입력칸 (Command). 홈 아래 상자와 키보드 위로 커진 상자는 같은 요소다.
// 키보드와 패널의 열림 상태를 따로 관리한다. 닫을 때도 초안을 보존한다.
// #app 바깥에 한 번만 만든다: 홈이 3초마다 다시 그려져도 글과 키보드가 사라지지 않게.

import { ApiError, type CatalogChip, type OwnerApi, type PaymentMode } from "./api.js";
import { app, refreshPaymentStatus, refreshSoon, setPaymentStatus } from "./app.js";
import { busy, esc, ic, toast, usdc } from "./ui.js";

export type ComposerState = {
  /** 잠겼으면 그 이유 (입력칸 대신 자물쇠 줄) */
  locked?: string;
  agent: string;
  perTx: string;
  /** 작성 화면에 표시하는 하루 최대 */
  dailyMax?: string;
  recent: string[];
};

const KEY = "cs.draft";
/** 입력칸이 비어 있을 때 보여 주는 추천. 지갑 서버의 /api/catalog(판매 서버 상품)에서, 못 받으면 아래 기본값 */
const SUGGEST: CatalogChip[] = [
  { id: "d1", label: "내일 서울 날씨 예보 사 와", task_text: "내일 서울 날씨 예보 사 와", scenario: "normal" },
  { id: "d2", label: "오늘 원·달러 환율 데이터 사 와", task_text: "오늘 원·달러 환율 데이터 사 와", scenario: "normal" },
  { id: "d3", label: "오늘 주요 뉴스 요약 사 와", task_text: "오늘 주요 뉴스 요약 사 와", scenario: "normal" },
];
/**
 * 칩에 보일 짧은 이름. 누르면 입력칸에 원래 글이 다 들어간다.
 * 서버가 short_label을 주면 그대로, 아니면 글에서 날짜·장소·사는 것만 뽑고, 그것도 안 되면 첫 문장을 자른다.
 */
const GOODS: [RegExp, string][] = [
  [/항공|비행|왕복|편도/, "항공권"],
  [/숙박|호텔|숙소|1박|2박/, "숙소"],
  [/날씨|옷차림|기온/, "날씨"],
  [/환전/, "환전"],
  [/환율/, "환율"],
  [/주가|주식|시세/, "시세"],
  [/뉴스/, "뉴스"],
];
export function shortText(text: string, limit = 22): string {
  const t = text.replace(/판매자\s*https?:\/\/\S+/g, "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  const goods = [...new Set(GOODS.filter(([re]) => re.test(t)).map(([, w]) => w))];
  const date = /\d{1,2}\/\d{1,2}(?:\s*~\s*\d{1,2}(?:\/\d{1,2})?)?/.exec(t)?.[0].replace(/\s+/g, "");
  const place = /([가-힣A-Za-z]{2,})\s*(출장|여행|왕복|편도)/.exec(t);
  const nights = /\d+박/.exec(t)?.[0];
  if (goods.length && (date || place || nights)) {
    // 예약하는 것(항공권·숙소·환전)엔 "예약", 알아보는 것(날씨·시세 등)은 뒤에 붙인다
    const BOOK = ["항공권", "숙소", "환전"];
    const book = goods.filter((g) => BOOK.includes(g));
    const look = goods.filter((g) => !BOOK.includes(g));
    const what = [book.length ? `${book.join("·")}${/예약/.test(t) ? " 예약" : ""}` : "", look.join("·")].filter(Boolean).join(", ");
    const head = [date, place ? `${place[1]} ${place[2]}` : "", nights].filter(Boolean).join(" ");
    return `${head} · ${what}`;
  }
  const first = t.replace(/\s*\([^)]*\)/g, "").split(/(?<=[.!?])\s|\.\s*$/)[0]!.replace(/[.\s]+$/, "");
  return first.length > limit ? `${first.slice(0, limit).trim()}…` : first;
}
function chipLabel(c: CatalogChip): string {
  if (c.short_label?.trim()) return c.short_label.trim();
  if (c.label && c.label !== c.task_text && c.label.length <= 24) return c.label;
  return shortText(c.task_text);
}

let catalogFor: string | undefined;
let catalogChips: CatalogChip[] = SUGGEST;
/** 에이전트가 바뀌었을 때만 다시 받는다 */
function loadCatalog(): void {
  const key = `${app.api.mock}:${app.api.agentId ?? ""}`;
  if (catalogFor === key) return;
  catalogFor = key;
  void app.api
    .catalog()
    .then((c) => {
      if (c.length) catalogChips = c;
      paintExtra();
    })
    .catch(() => {});
}
let el: HTMLElement | undefined;
let state: ComposerState | undefined;

function loadDraft(): string {
  try {
    return sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}
function saveDraft(v: string): void {
  try {
    if (v) sessionStorage.setItem(KEY, v);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* 저장 못 해도 화면에는 남는다 */
  }
}

function build(): HTMLElement {
  const root = document.createElement("div");
  root.id = "composer";
  root.className = "composer";
  root.hidden = true;
  root.innerHTML = `
    <div class="composer-scrim"></div>
    <div class="composer-wrap">
      <div class="composer-head">
        <span class="stack"><span class="t15b">에이전트에게 맡기기</span><span class="dim t12" data-agent></span></span>
        <button type="button" class="pill" data-act="close">닫기</button>
      </div>
      <div class="composer-lock" data-lock>${ic.lock(18)}<span class="dim" data-lock-text></span></div>
      <div class="composer-box" data-box>
        <span class="composer-ic">${ic.msg()}</span>
        <textarea rows="1" maxlength="2000" placeholder="에이전트에게 맡길 일" aria-label="에이전트에게 맡길 일" enterkeyhint="enter"></textarea>
        <button type="button" class="send-ic off" data-act="send" aria-label="일 맡기기">${ic.up()}</button>
      </div>
      <p class="composer-error t13" data-submit-error role="status" hidden></p>
      <div class="composer-extra">
        <p class="dim t12" style="line-height:18px" data-limit></p>
        <p class="t12" style="line-height:18px;color:var(--ask)" data-hint hidden></p>
        <div data-suggest></div>
        <div data-recent></div>
      </div>
    </div>
    <dialog class="composer-dialog" aria-labelledby="mock-task-title" aria-describedby="mock-task-note">
      <form method="dialog">
        <h2 class="title-md" id="mock-task-title">모의 결제로 일을 맡길까요?</h2>
        <p class="muted" id="mock-task-note">내역에는 모의 결제로 기록되고, 실제 USDC 잔액은 차감되지 않아요.</p>
        <div class="row-2">
          <button type="submit" class="btn press" value="cancel" autofocus>취소</button>
          <button type="submit" class="btn btn-primary press" value="confirm">모의로 맡기기</button>
        </div>
      </form>
    </dialog>`;
  document.body.append(root);

  const ta = root.querySelector("textarea")!;
  const send = root.querySelector<HTMLButtonElement>('[data-act="send"]')!;
  const errorLine = root.querySelector<HTMLElement>("[data-submit-error]")!;
  const confirmation = root.querySelector("dialog")!;
  let pending: { api: OwnerApi; agentId?: string; text: string; requestId: string } | undefined;
  let acceptedMock: { api: OwnerApi; revision: number } | undefined;
  let submitting = false;
  ta.value = loadDraft();
  // 시험 칩의 글을 고치거나 지우면 기대 결과 한 줄도 내린다
  ta.addEventListener("input", () => {
    const hint = root.querySelector<HTMLElement>("[data-hint]")!;
    if (!hint.hidden && ta.value !== hint.dataset.for) hint.hidden = true;
  });

  const grow = () => {
    if (!root.classList.contains("open")) {
      ta.style.height = "";
      return;
    }
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, Math.round((window.visualViewport?.height ?? window.innerHeight) * 0.3))}px`;
  };
  const sync = () => {
    send.classList.toggle("off", !ta.value.trim());
    saveDraft(ta.value);
    const sg = root.querySelector<HTMLElement>("[data-suggest]");
    if (sg) sg.hidden = !!ta.value.trim();
  };
  sync();

  const open = () => {
    if (root.classList.contains("open")) return;
    root.classList.add("open");
    paintExtra();
    grow();
  };
  const collapse = () => {
    root.classList.remove("open");
    ta.blur();
    ta.scrollTop = 0;
    errorLine.hidden = true;
    grow();
  };

  ta.addEventListener("focus", () => {
    open();
    // 키보드가 다 올라온 뒤 높이를 다시 잰다 (아이폰은 resize가 늦거나 한 번만 온다)
    for (const ms of [120, 350, 700]) setTimeout(kb, ms);
  });
  ta.addEventListener("input", () => {
    errorLine.hidden = true;
    sync();
    grow();
  });
  root.querySelector(".composer-scrim")!.addEventListener("click", collapse);
  // 칩·보내기를 눌러도 키보드가 내려가지 않게
  const KEEP = "[data-recent-text], [data-act='send'], summary";
  for (const ev of ["pointerdown", "mousedown"] as const)
    root.querySelector(".composer-wrap")!.addEventListener(ev, (e) => {
      if ((e.target as Element).closest(KEEP) && root.classList.contains("open")) e.preventDefault();
    });
  /** 칩을 누른 뒤 키보드가 내려갔으면 바로 다시 올린다 (누른 손가락 동작 안이라 아이폰도 허락함) */
  const keepFocus = () => {
    if (root.classList.contains("open") && document.activeElement !== ta) ta.focus({ preventScroll: true });
  };

  async function confirmMock(api: OwnerApi): Promise<boolean> {
    const revision = app.paymentModeRevision;
    if (acceptedMock?.api === api && acceptedMock.revision === revision) return true;
    if (root.hidden || !root.classList.contains("open")) return false;
    ta.blur();
    confirmation.returnValue = "";
    const accepted = await new Promise<boolean>((resolve) => {
      confirmation.addEventListener("close", () => resolve(confirmation.returnValue === "confirm"), { once: true });
      confirmation.showModal();
    });
    if (accepted && app.api === api) acceptedMock = { api, revision };
    return accepted;
  }

  async function submitTask(text: string): Promise<boolean> {
    const api = app.api;
    const agentId = api.agentId;
    if (pending?.api !== api || pending.agentId !== agentId || pending.text !== text) {
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      pending = { api, agentId, text, requestId };
    }
    const { requestId } = pending;
    // 상태를 모르거나(예전 서버·끊김) 아직 확인 중이면 한 번 다시 확인한다. 서버도 접수 직전에 다시 확인한다
    const known = app.paymentStatus?.state;
    if (!known || known === "unsupported" || known === "offline") await refreshPaymentStatus();
    if (app.paymentStatus?.state === "unsupported") {
      // 결제 상태 확인이 없는 예전 지갑 서버: 예전 방식으로 맡긴다 (배포 순서와 상관없이 접수되게)
      await api.createTask(text, { agentId, requestId, legacy: { fallbackMax: state?.dailyMax ?? state?.perTx } });
      pending = undefined;
      return true;
    }
    const sendTask = (paymentMode?: PaymentMode) => api.createTask(text, { agentId, paymentMode, requestId });
    const mock = app.paymentStatus?.state === "mock";
    if (mock && !(await confirmMock(api))) return false;
    try {
      await sendTask(mock ? "mock" : app.paymentStatus?.state === "ready" ? "hsp" : undefined);
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "MOCK_CONFIRMATION_REQUIRED") throw error;
      setPaymentStatus({ state: "mock" });
      if (!(await confirmMock(api))) return false;
      await sendTask("mock");
    }
    pending = undefined;
    return true;
  }

  root.addEventListener("click", async (e) => {
    const t = e.target as Element;
    if (t.closest("summary")) return void setTimeout(keepFocus, 0);
    const rec = t.closest<HTMLElement>("[data-recent-text]");
    if (rec) {
      ta.value = rec.dataset.recentText!;
      errorLine.hidden = true;
      // 공격 시험 칩: 지갑이 어떻게 막아야 하는지 입력칸 아래에 한 줄
      const hint = root.querySelector<HTMLElement>("[data-hint]")!;
      hint.textContent = rec.dataset.expect ? `시험: ${rec.dataset.expect}` : "";
      hint.hidden = !rec.dataset.expect;
      hint.dataset.for = ta.value;
      sync();
      grow();
      ta.focus({ preventScroll: true });
      return;
    }
    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "close") return collapse();
    if (!act && t.closest("[data-box]") && t !== ta) ta.focus({ preventScroll: true });
    if (act === "send") {
      if (submitting) return;
      if (!root.classList.contains("open") || !ta.value.trim()) return void ta.focus();
      submitting = true;
      errorLine.hidden = true;
      try {
        const text = ta.value.trim();
        if (!(await busy(send, "", () => submitTask(text)))) return;
        if (ta.value.trim() === text) ta.value = "";
        root.querySelector<HTMLElement>("[data-hint]")!.hidden = true;
        sync();
        collapse();
        toast("맡겼어요 · 내역에서 진행을 볼 수 있어요");
        refreshSoon();
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.code === "HSP_IP_BLOCKED") setPaymentStatus({ state: "ip_blocked" });
          if (error.code === "HSP_UNAVAILABLE") setPaymentStatus({ state: "unavailable" });
          if (error.code === "PAYMENT_MODE_CHANGED") void refreshPaymentStatus();
        }
        errorLine.textContent = error instanceof Error ? error.message : "맡기지 못했어요";
        errorLine.hidden = false;
        if (!root.classList.contains("open")) toast(errorLine.textContent);
      } finally {
        submitting = false;
      }
    }
  });

  // 키보드 높이만큼 커진 상자를 올린다 (visualViewport가 없으면 화면 아래)
  const vv = window.visualViewport;
  function kb(): void {
    const h = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    root.style.setProperty("--kb", `${h}px`);
    // 보이는 높이: 커진 상자가 이보다 크면 아래(추천·최근)만 스크롤 → 키보드 위 막대에 가리지 않는다
    root.style.setProperty("--vvh", `${vv ? vv.height : window.innerHeight}px`);
    root.classList.toggle("kb", h > 40);
  }
  vv?.addEventListener("resize", kb);
  vv?.addEventListener("scroll", kb);
  kb();
  return root;
}

function paintExtra(): void {
  if (!el || !state) return;
  // 일마다 예산을 따로 정하지 않는다. 지갑은 결제 한 건이 1회 최대를, 하루 합계가 하루 최대를 넘는지만 본다
  el.querySelector<HTMLElement>("[data-limit]")!.textContent =
    `결제 한 건이 1회 최대 ${usdc(state.perTx)} USDC를 넘으면 지갑이 서명하지 않아요${state.dailyMax ? ` · 하루 최대 ${usdc(state.dailyMax)}` : ""} · 글로는 정책이 안 바뀌어요`;
  const sg = el.querySelector<HTMLElement>("[data-suggest]")!;
  // 정상 칩 3개를 먼저, 공격 칩은 "공격 시험해 보기"에 시나리오마다 하나씩 접어 둔다 (데모용)
  // 비교해서 고르는 일(compare)을 앞에, 그다음 정상 구매. 둘 다 "맡겨 보세요"에 3개까지
  const SAFE = ["compare", "normal"];
  const normal = [...catalogChips.filter((c) => c.scenario === "compare"), ...catalogChips.filter((c) => c.scenario === "normal")].slice(0, 3);
  const seen = new Set<string>();
  const attacks = catalogChips.filter((c) => !SAFE.includes(c.scenario) && !seen.has(c.scenario) && seen.add(c.scenario));
  // 공격 칩은 시나리오 이름(":" 앞)만 칩에, 기대 결과(":" 뒤)는 누르면 입력칸 아래에
  const chip = (c: CatalogChip, attack = false) => {
    const [head, ...tail] = (c.scenario_label ?? "").split(/:\s*/);
    const label = attack && head?.trim() ? head.trim() : chipLabel(c);
    const expect = attack ? tail.join(": ").trim() : "";
    return `<button type="button" class="pill" title="${esc(c.task_text)}" data-recent-text="${esc(c.task_text)}"${expect ? ` data-expect="${esc(expect)}"` : ""}><span class="ellipsis">${esc(label)}</span></button>`;
  };
  sg.innerHTML = `<p class="t13 muted" style="margin-top:14px">이런 일을 맡겨 보세요</p><div class="chips" style="margin-top:8px;flex-wrap:wrap">${(normal.length ? normal : catalogChips.slice(0, 3)).map((c) => chip(c)).join("")}</div>${
    attacks.length
      ? `<details class="more-tasks" style="margin-top:6px"><summary><span class="t13 muted">공격 시험해 보기 · 지갑이 막는지 보기</span><span class="dim">${ic.chevD()}</span></summary><div class="chips" style="margin-top:4px;flex-wrap:wrap">${attacks.map((c) => chip(c, true)).join("")}</div></details>`
      : ""
  }`;
  sg.hidden = !!el.querySelector("textarea")!.value.trim();
  el.querySelector("[data-recent]")!.innerHTML = state.recent.length
    ? `<p class="t13 muted" style="margin-top:14px">최근 맡긴 일</p><div class="chips" style="margin-top:8px;flex-wrap:wrap">${state.recent
        .map((r) => `<button type="button" class="pill" title="${esc(r)}" data-recent-text="${esc(r)}"><span class="ellipsis">${esc(shortText(r, 26))}</span></button>`)
        .join("")}</div>`
    : "";
}

/** 홈이 그려질 때마다 부른다. 상자 자체(글·포커스)는 건드리지 않고 둘레만 바꾼다 */
export function showComposer(s: ComposerState): void {
  el ??= build();
  loadCatalog();
  state = s;
  el.hidden = false;
  el.classList.toggle("locked", !!s.locked);
  el.querySelector("[data-lock-text]")!.textContent = s.locked ?? "";
  const mock = app.paymentStatus?.state === "mock";
  el.querySelector("[data-agent]")!.textContent = `${s.agent}${mock ? " · 모의 결제" : ""}`;
  el.querySelector('[data-act="send"]')!.setAttribute("aria-label", mock ? "모의로 맡기기" : "일 맡기기");
  if (s.locked) el.querySelector("textarea")!.blur();
  if (el.classList.contains("open")) paintExtra();
}

/** 홈이 아닌 화면에서는 숨긴다 (쓴 글은 남겨 둠) */
export function hideComposer(): void {
  if (!el || el.hidden) return;
  const dialog = el.querySelector("dialog")!;
  if (dialog.open) dialog.close();
  el.querySelector("textarea")!.blur();
  el.classList.remove("open");
  el.hidden = true;
}
