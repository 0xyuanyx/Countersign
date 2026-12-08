import "./styles.css";
import { HttpOwnerApi } from "./api.js";
import { app, closeAllSheets, paint, parseHash, refresh, selectAgent, startPolling } from "./app.js";
import { isStandalone, parsePairing, store, type Pairing } from "./auth.js";
import { MockOwnerApi } from "./mock.js";
import { activity } from "./screens/activity.js";
import { autoPrompt } from "./screens/approval.js";
import { detail } from "./screens/detail.js";
import { installGuide, pairScreen, pinSetup, splash, unlock } from "./screens/gates.js";
import { deposit, home } from "./screens/home.js";
import { agentSetup, connect, leaveConnect } from "./screens/onboard.js";
import { policy, settings } from "./screens/more.js";
import { openApproval } from "./screens/approval.js";
import { checkNotifications } from "./notify.js";
import { agentEdit } from "./screens/agent.js";
import { hideComposer } from "./composer.js";
import { desktopSides } from "./desktop.js";
import { realRuns } from "./screens/runs.js";

/** 실제 창 높이를 --app-h로. 내용이 창보다 짧은데 문서가 밀려 있으면 맨 위로 되돌린다 (상태바 밑으로 밀림·출렁임 방지) */
function fitHeight(): void {
  const set = () => {
    document.documentElement.style.setProperty("--app-h", `${window.innerHeight}px`);
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc.scrollHeight <= window.innerHeight + 1 && window.scrollY !== 0) window.scrollTo(0, 0);
  };
  set();
  // 화면은 아이폰 때문에 1px 이상 길게 두지만(styles.css .screen), 내용이 창 안에 다 들어가는 화면은 손으로 밀리지 않게
  // html에 fits를 붙인다 (CSS가 그 화면만 touch-action:none). 스크롤 자체는 브라우저에 맡겨 긴 화면은 부드럽게 그대로
  const measure = () => {
    const screen = document.querySelector<HTMLElement>("#app > .screen");
    const last = screen?.lastElementChild;
    let fits = false;
    if (screen && last) {
      const pad = parseFloat(getComputedStyle(screen).paddingBottom) || 0;
      fits = last.getBoundingClientRect().bottom + window.scrollY + pad <= window.innerHeight + 1;
    }
    document.documentElement.classList.toggle("fits", fits);
    if (fits && window.scrollY !== 0) window.scrollTo(0, 0);
  };
  // 화면이 다시 그려질 때(#app이 바뀜)·내용이 바뀔 때·창 크기가 바뀔 때 다시 잰다
  let queued = 0;
  const later = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; measure(); }); };
  // 펼치기·접기(details open, class 바꿈)·그림 로드·애니메이션 끝에도 내용 높이가 바뀌므로 다시 잰다
  new MutationObserver(later).observe(document.body, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["open", "class", "hidden", "style"],
  });
  document.addEventListener("toggle", later, true);
  document.addEventListener("load", later, true);
  document.addEventListener("transitionend", later, true);
  document.addEventListener("click", later, true);
  window.addEventListener("resize", later);
  window.addEventListener("resize", set);
  window.addEventListener("orientationchange", () => setTimeout(set, 300));
  window.addEventListener("pageshow", set);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && set());
  // 홈 화면 앱은 켜진 뒤 잠깐 사이에 창 높이가 자리를 잡는다
  for (const ms of [100, 400, 1000]) setTimeout(set, ms);
}

const FORCE_MOCK = import.meta.env.VITE_MOCK === "1";
/** 알림으로 열었는데 요청 목록을 아직 못 받았을 때 기다리는 요청 id */
let pendingReq: string | undefined;

/** 데모: 홈을 6초쯤 본 뒤에 "처음 보는 판매자" 구매 요청이 온다 (일을 맡기면 그 일로 더 일찍) */
let demoTimer: number | undefined;

function render(): void {
  const r = app.route;
  // 에이전트 편집·기본 규칙은 그 에이전트의 정책·잔액으로 그린다
  if ((r.name === "agent" || r.name === "setup") && app.data.agents.some((a) => a.id === r.id) && app.api.agentId !== r.id) return selectAgent(r.id);
  if (app.api instanceof MockOwnerApi && r.name === "home" && demoTimer === undefined) {
    const api = app.api;
    demoTimer = window.setTimeout(() => api.demoRequest(), 6000);
  }
  const screen =
    r.name === "activity"
      ? activity()
      : r.name === "policy"
        ? policy()
        : r.name === "settings"
          ? settings()
          : r.name === "entry"
            ? detail(r.id)
            : r.name === "connect"
              ? connect()
              : r.name === "setup"
                ? agentSetup(r.id)
                : r.name === "agent"
                  ? agentEdit(r.id)
                  : home();
  // 맡길 일 상자는 홈에서만 (home()이 다시 보여 줌). 쓴 글은 남아 있다
  if (r.name !== "home" && r.name !== "req" && r.name !== "deposit") hideComposer();
  paint(screen);
  if (r.name === "deposit") {
    history.replaceState(null, "", "#/home");
    app.route = { name: "home" };
    deposit();
    return;
  }
  if (r.name === "connect" || r.name === "setup") return;
  if (r.name === "req") {
    // 알림에서 들어온 구매 요청: 홈을 깔고 그 요청 시트를 띄운다 (주소는 홈으로 바꿔 둠)
    history.replaceState(null, "", "#/home");
    app.route = { name: "home" };
    const req = app.data.requests.find((x) => x.id === r.id && x.status === "pending");
    if (req) openApproval(req);
    else pendingReq = r.id;
    return;
  }
  if (pendingReq) {
    const req = app.data.requests.find((x) => x.id === pendingReq && x.status === "pending");
    if (req) {
      pendingReq = undefined;
      openApproval(req);
      return;
    }
    if (app.data.loadedAt) pendingReq = undefined;
  }
  autoPrompt();
}

// ─── 보던 화면 기억 · 최근에 쓴 앱은 다시 잠그지 않기 ───
const LAST_ROUTE = "cs.lastRoute";
const ACTIVE_AT = "cs.activeAt";
/** 마지막으로 앱을 쓴 뒤 이 시간 안에 다시 열면 잠금을 묻지 않는다. 돈이 나가거나 정책을 바꾸는 동작은 따로 매번 묻는다 */
const RELOCK_MS = 5 * 60_000;
const RESTORABLE = /^#\/(home|activity|policy|settings|agent\/[\w-]+|p\/[\w-]+)$/;
function lsGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function lsSet(k: string, v: string): void {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 저장 못 하면 다음에 다시 묻는다 */
  }
}
function markActive(): void {
  lsSet(ACTIVE_AT, String(Date.now()));
}
function recentlyActive(): boolean {
  const t = Number(lsGet(ACTIVE_AT) ?? 0);
  return t > 0 && Date.now() - t < RELOCK_MS;
}
/** 잠금을 풀고 앱을 쓰는 동안 "마지막 사용" 시각을 남긴다 (10초에 한 번) */
function trackActivity(): void {
  let last = 0;
  const bump = () => {
    if (Date.now() - last < 10_000) return;
    last = Date.now();
    markActive();
  };
  document.addEventListener("pointerdown", bump, { passive: true });
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && markActive());
  window.addEventListener("pagehide", markActive);
}
// 아이폰 Safari는 user-scalable=no를 무시하고 핀치 확대를 허용한다 → 제스처를 막는다
for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

/** QR 링크(#pair=…)로 열렸으면 토큰을 꺼내고 주소창에서 바로 지운다 */
function takePairLink(): Pairing | undefined {
  if (!location.hash.includes("pair=")) return undefined;
  const p = parsePairing(location.href);
  history.replaceState(null, "", location.pathname + location.search);
  return p;
}

async function boot(): Promise<void> {
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js");
    // 열린 앱에서 알림을 누르면: 비밀번호 → 그 화면 (구매 요청이면 시트, 막은 결제면 거절 상세)
    navigator.serviceWorker.addEventListener("message", async (e: MessageEvent<{ type?: string; hash?: string }>) => {
      if (e.data?.type !== "open" || !e.data.hash || !app.api) return;
      const hash = e.data.hash;
      if (!(await unlock({ title: hash.startsWith("#/req/") ? "구매 요청을 확인해요" : "막은 결제를 확인해요", autoFace: true }))) return;
      location.hash = hash;
    });
  }
  // 실제 실행 기록(#/runs)은 매칭·비밀번호 없이 먼저 보여 준다. 닫으면 평소 흐름으로
  if (location.hash === "#/runs") {
    await realRuns();
    history.replaceState(null, "", location.pathname + location.search);
  }
  const link = takePairLink();
  const resume = recentlyActive() && store.hasPin() && (FORCE_MOCK || !!store.pairing()) && !link;
  // 스플래시는 앱을 열 때마다 보여 준다. 방금까지 쓰던 앱을 다시 열면(새로고침·앱 전환) 잠금 없이 보던 화면으로
  await splash();

  let pairing = FORCE_MOCK ? { base: "", token: "", label: "데모", mock: true } : store.pairing();
  // 새 QR로 열었으면 다시 매칭
  // 체험용 샘플로 들어가 있던 브라우저도 실제 지갑 QR로 열면 실제 지갑으로 연결한다
  if (link && pairing && !FORCE_MOCK && (pairing.mock || link.token !== pairing.token)) pairing = undefined;

  // 처음 여는 거면(매칭이나 비밀번호 전) 브라우저에서는 홈 화면 추가 안내부터.
  // 아이폰은 Safari와 홈 화면 앱이 저장소를 따로 쓴다 → 홈 화면 앱 안에서 매칭해야 한다
  const guide = (!pairing || !store.hasPin()) && !isStandalone() ? await installGuide({ hadPairLink: !!link }) : undefined;

  // "체험용 샘플"을 고르면 저장된 실제 지갑 연결이 있어도 샘플로 연다 (모의 금액만, 지갑 서버·HSP를 부르지 않음).
  // 예전에는 저장된 연결이 있으면 이 선택이 무시돼 실제 지갑으로 결제가 나갔다. 실제 지갑으로 돌아가려면 지갑 QR을 다시 찍는다
  if (guide === "demo") pairing = undefined;
  if (!pairing) {
    pairing = guide === "demo" ? { base: "", token: "", label: "데모", mock: true, sample: true } : await pairScreen(link);
    store.setPairing(pairing);
    app.api = pairing.mock ? new MockOwnerApi(!pairing.sample && !location.search.includes("sample")) : new HttpOwnerApi(pairing.base, pairing.token);
    // 다시 매칭한 폰은 앱 비밀번호가 이미 있다 → 새로 만들지 않고 그 비밀번호로 연다
    if (!store.hasPin()) await pinSetup(pairing.mock ? "데모 지갑" : pairing.label);
    else while (!(await unlock({ title: "앱 비밀번호를 입력해 주세요", subtitle: `${pairing.mock ? "데모 지갑" : pairing.label}에 다시 연결했어요 · 비밀번호는 그대로예요`, autoFace: true })));
  } else {
    app.api = pairing.mock ? new MockOwnerApi(!pairing.sample && !location.search.includes("sample")) : new HttpOwnerApi(pairing.base, pairing.token);
    if (!store.hasPin()) await pinSetup(pairing.mock ? "데모 지갑" : pairing.label);
    else {
      void refresh();
      if (!resume) await unlock({ autoFace: true });
    }
  }

  app.render = render;
  app.afterRefresh = checkNotifications;
  markActive();
  trackActivity();
  // 주소에 화면이 없으면(홈 화면 앱은 늘 "/"로 열림) 홈으로. 앱을 다시 열면 마지막 화면(설정 등)이 아니라 홈에서 시작한다
  if (!location.hash || location.hash === "#/") history.replaceState(null, "", "#/home");
  app.route = parseHash();
  window.addEventListener("hashchange", () => {
    if (RESTORABLE.test(location.hash)) lsSet(LAST_ROUTE, location.hash);
    closeAllSheets();
    if (app.route.name === "connect") leaveConnect();
    app.route = parseHash();
    render();
  });
  render();
  startPolling();
  relockOnReturn();
}

/** 3분 넘게 나가 있다 돌아오면 스플래시 뒤 홈으로 (그 안에 돌아오면 하던 화면 그대로). 5분 넘게 떠나 있었으면 다시 잠근다 */
const SPLASH_AFTER_MS = 3 * 60_000;
function relockOnReturn(): void {
  let locking = false;
  let hiddenAt = 0;
  let cover: HTMLElement | undefined;
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      // 떠날 때 미리 스플래시 바탕을 덮어 둔다: 돌아올 때 하던 화면이 잠깐 비치지 않게 (앱 전환기 미리보기에도 안 보이게)
      if (!cover && !locking) {
        cover = document.createElement("div");
        cover.className = "splash";
        document.body.append(cover);
      }
      return;
    }
    if (locking) return;
    locking = true;
    // 홈 화면 앱은 다시 열 때 페이지를 새로 읽지 않고 그대로 돌아온다 → 들어올 때마다 스플래시가 보이게 여기서도 띄운다
    const away = hiddenAt && Date.now() - hiddenAt >= SPLASH_AFTER_MS;
    hiddenAt = 0;
    const c = cover;
    cover = undefined;
    if (away) {
      const shown = splash();
      c?.remove(); // 스플래시가 붙은 뒤에 바탕을 걷는다
      // 돌아오면 홈으로 (스플래시 뒤에서 바꿔 둔다). 답을 기다리는 구매 요청 화면은 그대로 둔다
      if (!location.hash.startsWith("#/req/") && location.hash !== "#/home") location.hash = "#/home";
      await shown;
    } else c?.remove();
    if (!recentlyActive()) {
      await unlock({ autoFace: true });
      markActive();
    }
    locking = false;
  });
}

desktopSides();
fitHeight();
void boot();
