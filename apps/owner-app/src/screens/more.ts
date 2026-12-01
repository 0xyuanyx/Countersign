// 정책 탭과 설정 탭 (한도 바꾸기·판매자 보기·체인은 서버 정책 그대로, HSK 메인넷은 다음 단계. 설정은 연결·Face ID·다시 매칭)

import { ApiError, chainIds } from "../api.js";
import { app, currentAgent, goneAgents, openSheet, refreshSoon, type Screen } from "../app.js";
import { createPasskey, isStandalone, passkeySupported, store } from "../auth.js";
import { addrHtml, busy, esc, ic, toast, usdc } from "../ui.js";
import { agentState, chainName, offlineBanner, tabs } from "./common.js";
import { installGuide, pinChange, unlock } from "./gates.js";
import { enableNotifications, notifyPermission } from "../notify.js";

const row = (label: string, value: string, act?: string) =>
  `<${act ? `button type="button" data-act="${act}"` : "div"} class="list-row" style="width:100%;text-align:left;min-height:56px">
    <span class="stack"><span class="t15">${label}</span></span><span class="muted t15" style="display:flex;align-items:center;gap:6px">${value}${act ? ic.chevR() : ""}</span>
  </${act ? "button" : "div"}>`;

/** 네트워크 줄: 서버 정책의 체인을 그대로 보여 주기만 한다 (체인은 정책 파일에서 바꿈). HSK 메인넷은 메인넷 출시 때까지 비활성 */
const chainRow = (label: string, on: boolean, note: string, disabled = false) =>
  `<div class="list-row" style="min-height:60px">
    <span class="stack"><span class="t15" style="${disabled ? "color:var(--fg3)" : ""}">${label}</span>${note ? `<span class="dim t12">${note}</span>` : ""}</span>
    <span class="switch ${on ? "on" : ""} ${disabled ? "disabled" : ""}" role="switch" aria-checked="${on}" aria-disabled="true"><span></span></span>
  </div>`;

export function policy(): Screen {
  const p = app.data.policy;
  const html = `
  <div class="screen with-tabs">
    <div class="topbar"><h1 class="title-md">정책</h1>${currentAgent() ? `<button type="button" class="chip-agent press" data-act="agents"><span class="av"><img src="/mark.svg" width="22" height="22" alt=""></span>${esc(currentAgent()!.name)}${ic.chevD()}</button>` : "<span></span>"}</div>
    ${offlineBanner()}
    <p class="muted t13" style="margin-top:8px;line-height:20px">이 에이전트에만 적용돼요 · 에이전트는 이 값을 바꿀 수 없고, 바꿀 때마다 비밀번호를 물어봐요</p>
    <section class="card" style="margin-top:16px;padding:0 16px">
      ${row("1회 최대", `${usdc(p?.per_tx_max)} USDC`, "per")}
      <div class="divider"></div>
      ${row("하루 최대", `${usdc(p?.daily_max)} USDC`, "daily")}
      <div class="divider"></div>
      ${row("오늘 남은 돈", `${usdc(p?.remaining_24h)} USDC`)}
    </section>
    <div class="section-head"><span class="h">네트워크 수수료</span></div>
    <section class="card" style="margin-top:8px;padding:0 16px">
      ${row("결제마다 최대", `<span data-fee>${feeText(p?.max_network_fee)}</span>`, "fee")}
    </section>
    <p class="dim t12" style="margin-top:8px;line-height:18px" data-fee-note>${feeNote(p?.max_network_fee)}</p>
    <div class="section-head"><span class="h">허용 네트워크 · 토큰은 USDC만</span></div>
    <section class="card" style="margin-top:8px;padding:0 16px">
      ${chainIds(p)
        .map((id) => chainRow(esc(chainName(id)), true, `체인 ${id}`))
        .join('<div class="divider"></div>')}
      ${chainIds(p).length ? '<div class="divider"></div>' : ""}
      ${chainIds(p).includes(177) ? "" : chainRow(esc(chainName(177)), false, "메인넷 출시 때 열어요 · 지금은 테스트넷만", true)}
    </section>
    <p class="dim t12" style="margin-top:8px;line-height:18px">HSK는 HashKey Chain(체인), HSP는 그 위에서 결제를 처리하는 HashKey 결제 서비스예요 · 지금은 테스트용 Ethereum Sepolia USDC로 HSP 결제를 해요</p>
    <div class="section-head"><span class="h">바로 결제하는 판매자</span><span class="dim t13">${p?.sellers.length ?? 0}곳</span></div>
    <section class="card" style="margin-top:8px;padding:4px 16px">
      ${
        p?.sellers.length
          ? p.sellers.map((s, i) => `${i ? '<div class="divider"></div>' : ""}<div style="padding:12px 0;display:flex;flex-direction:column;gap:4px"><span class="t15">${esc(s.name)}</span>${addrHtml(s.address)}</div>`).join("")
          : `<p class="empty">아직 없어요. 처음 보는 판매자는 결제 전에 물어봐요</p>`
      }
    </section>
    <p class="dim t12" style="margin-top:8px;line-height:18px">등록한 이름인데 주소가 다르면 묻지 않고 거절해요</p>
  </div>
  ${tabs("policy")}`;
  return {
    html,
    bind: (root) => {
      if (p && p.max_network_fee === undefined)
        void app.api
          .policyFile()
          .then((f) => {
            const v = (f.maxNetworkFee as string | null | undefined) ?? "0";
            const el = root.querySelector("[data-fee]");
            if (!el) return;
            el.setAttribute("data-v", v ?? "0");
            el.innerHTML = feeText(v);
            root.querySelector("[data-fee-note]")!.textContent = feeNote(v);
          })
          .catch(() => {
            const el = root.querySelector("[data-fee]");
            if (el) el.textContent = "정하기";
          });
      root.addEventListener("click", (e) => {
        const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
        if (act === "per") editLimit("perTxMax", p?.per_tx_max ?? "0.5", p?.daily_max ?? "5");
        if (act === "daily") editLimit("dailyMax", p?.daily_max ?? "5", p?.per_tx_max ?? "0.5");
        if (act === "agents") void import("./home.js").then((m) => m.agentsSheet());
        if (act === "fee") void editFee(root.querySelector("[data-fee]")?.getAttribute("data-v") ?? (p?.max_network_fee === undefined ? undefined : (p.max_network_fee ?? "0")));
      });
    },
  };
}

/** 정책 요약에 수수료 최대가 없으면(옛 서버) 정책 파일에서 읽어 채운다 */
function feeText(v: string | null | undefined): string {
  if (v === undefined) return "…";
  return !v || Number(v) === 0 ? '<span style="color:var(--ask)">0 · 실제 결제 막힘</span>' : `${esc(usdc(v))} USDC`;
}
function feeNote(v: string | null | undefined): string {
  return v !== undefined && (!v || Number(v) === 0)
    ? "실제 HSP 결제는 네트워크 수수료가 붙어서, 0이면 지갑이 서명하지 않아요. 결제마다 낼 수 있는 최대를 정해 주세요"
    : "실제 HSP 결제에 붙는 네트워크 수수료(가스)를 결제마다 이만큼까지 내요. 넘으면 서명하지 않아요";
}

/** 네트워크 수수료 최대 (maxNetworkFee): 0도 넣을 수 있다 (= 수수료 붙는 결제 막기) */
async function editFee(cur: string | undefined): Promise<void> {
  if (cur === undefined) cur = await app.api.policyFile().then((f) => (f.maxNetworkFee as string | null | undefined) ?? "0").catch(() => "0");
  const now = cur ?? "0";
  openSheet(
    `<h1 class="title-md">네트워크 수수료 최대</h1>
     <p class="muted t13" style="margin-top:6px">지금 ${Number(now) ? `${esc(usdc(now))} USDC` : "0 (수수료 붙는 결제는 막힘)"}</p>
     <label class="t13 dim" for="fee" style="margin-top:20px">결제 한 번에 낼 수 있는 수수료</label>
     <div style="display:flex;align-items:center;gap:8px;margin-top:8px">
       <input id="fee" class="field" inputmode="decimal" autocomplete="off" style="font-size:22px;font-weight:600" value="${esc(now)}" data-v>
       <span class="muted" style="flex:none">USDC</span>
     </div>
     <p class="dim t12" style="margin-top:10px;line-height:18px" data-hint>1회 최대와 따로 세요. 0이면 실제 HSP 결제를 모두 막아요</p>
     <div class="bottom-actions" style="padding-top:16px"><button class="btn btn-primary press" data-act="save">저장</button></div>`,
    (sheet, close) => {
      const input = sheet.querySelector<HTMLInputElement>("[data-v]")!;
      const hint = sheet.querySelector<HTMLElement>("[data-hint]")!;
      sheet.querySelector('[data-act="save"]')!.addEventListener("click", async () => {
        const v = input.value.trim().replace(",", ".");
        if (!/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(v)) {
          hint.textContent = "0 이상 숫자를 넣어 주세요 (소수 6자리까지)";
          hint.style.color = "var(--bad-text)";
          return;
        }
        if (Number(v) === Number(now)) return void close();
        await close();
        if (!(await unlock({ title: `네트워크 수수료 최대를 ${usdc(v)} USDC로 바꿔요`, closable: true }))) return;
        try {
          await busy(undefined, "정책을 저장하는 중…", () => app.api.patchPolicy({ maxNetworkFee: v }));
          toast("정책을 바꿨어요. 다음 결제부터 적용돼요");
        } catch (e) {
          toast(e instanceof ApiError ? e.message : "바꾸지 못했어요");
        }
        refreshSoon();
      });
    },
    { label: "네트워크 수수료 최대" },
  );
}

/** 한도 바꾸기 (LimitSheet): 지금 값, 새 값, 다른 한도와의 관계 → 저장 → 비밀번호 */
function editLimit(key: "perTxMax" | "dailyMax", cur: string, other: string): void {
  const label = key === "perTxMax" ? "1회 최대 금액" : "하루 최대 금액";
  const hint =
    key === "perTxMax"
      ? `하루 최대 ${usdc(other)} USDC보다 클 수 없어요. 바꾸면 다음 결제부터 적용돼요`
      : `1회 최대 ${usdc(other)} USDC보다 작을 수 없어요. 바꾸면 다음 결제부터 적용돼요`;
  openSheet(
    `<h1 class="title-md" id="limit-title">${label}</h1>
     <p class="muted t13" style="margin-top:6px">지금 ${usdc(cur)} USDC</p>
     <label class="t13 dim" for="limit" style="margin-top:20px">새 ${label}</label>
     <div style="display:flex;align-items:center;gap:8px;margin-top:8px">
       <input id="limit" class="field" inputmode="decimal" autocomplete="off" style="font-size:22px;font-weight:600" value="${esc(usdc(cur))}" data-v>
       <span class="muted" style="flex:none">USDC</span>
     </div>
     <p class="dim t12" style="margin-top:10px;line-height:18px" data-hint>${hint}</p>
     <div class="bottom-actions" style="padding-top:16px"><button class="btn btn-primary press" data-act="save">저장</button></div>`,
    (sheet, close) => {
      const input = sheet.querySelector<HTMLInputElement>("[data-v]")!;
      const hintEl = sheet.querySelector<HTMLElement>("[data-hint]")!;
      setTimeout(() => input.select(), 380);
      const invalid = (v: string): string | undefined => {
        if (!/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(v) || Number(v) <= 0) return "0보다 큰 숫자를 넣어 주세요 (소수 6자리까지)";
        if (key === "perTxMax" && Number(v) > Number(other)) return `하루 최대 ${usdc(other)} USDC보다 클 수 없어요`;
        if (key === "dailyMax" && Number(v) < Number(other)) return `1회 최대 ${usdc(other)} USDC보다 작을 수 없어요`;
        return undefined;
      };
      input.addEventListener("input", () => {
        const bad = invalid(input.value.trim());
        hintEl.textContent = bad ?? hint;
        hintEl.style.color = bad ? "var(--bad-text)" : "";
      });
      sheet.querySelector('[data-act="save"]')!.addEventListener("click", async () => {
        const v = input.value.trim();
        const bad = invalid(v);
        if (bad) {
          hintEl.textContent = bad;
          hintEl.style.color = "var(--bad-text)";
          return;
        }
        if (Number(v) === Number(cur)) return void close();
        await close();
        if (!(await unlock({ title: `${label}을 ${usdc(cur)}에서 ${usdc(v)} USDC로 바꿔요`, closable: true }))) return;
        try {
          await busy(undefined, "정책을 저장하는 중…", () => app.api.patchPolicy({ [key]: v }));
          toast("정책을 바꿨어요. 다음 결제부터 적용돼요");
        } catch (e) {
          toast(e instanceof ApiError ? e.message : "바꾸지 못했어요");
        }
        refreshSoon();
      });
    },
    { label },
  );
}

export function settings(): Screen {
  const pair = store.pairing();
  const html = `
  <div class="screen with-tabs">
    <div class="topbar"><h1 class="title-md">설정</h1><span></span></div>
    <section class="card" style="margin-top:16px;padding:0 16px">
      ${row("앱 비밀번호", "6자리 · 바꾸기", "pin")}
      <div class="divider"></div>
      ${passkeySupported() ? row("Face ID", store.passkeyId() ? '<span style="color:var(--ok)">켜짐</span>' : "꺼짐", store.passkeyId() ? "face-off" : "face-on") : row("Face ID", '<span class="dim">HTTPS에서만</span>')}
    </section>
    <div class="section-head"><span class="h">에이전트</span></div>
    <section class="card" style="margin-top:8px;padding:0 16px">
      ${app.data.agents
        .filter((a) => a.connected)
        .map(
          (a) => `<a class="list-row press" href="#/agent/${esc(a.id)}" style="min-height:56px;gap:12px"><img src="/mark.svg" width="24" height="24" alt="" style="${a.paused ? "opacity:0.4" : ""}">
            <span class="t15" style="flex:1">${esc(a.name)}</span><span class="muted t13" style="display:flex;align-items:center;gap:6px">${agentState(a)}${ic.chevR()}</span></a><div class="divider"></div>`,
        )
        .join("")}
      <a class="list-row press" href="#/connect" style="min-height:56px;gap:12px">${ic.plus()}<span class="t15" style="flex:1">새 에이전트 연결</span>${ic.chevR()}</a>
      ${
        goneAgents().length
          ? `<div class="divider"></div><details class="gone-agents" data-k="gone">
              <summary class="list-row press" style="min-height:56px;justify-content:space-between;cursor:pointer"><span class="t15 muted">연결 끊은 에이전트 (${goneAgents().length})</span><span class="dim">${ic.chevD()}</span></summary>
              ${goneAgents()
                .map(
                  (a) => `<a class="list-row press" href="#/agent/${esc(a.id)}" style="min-height:52px;gap:12px"><img src="/mark.svg" width="24" height="24" alt="" style="opacity:0.4">
                    <span class="t15 muted" style="flex:1">${esc(a.name)}</span><span class="dim t13" style="display:flex;align-items:center;gap:6px">잔액·내역${ic.chevR()}</span></a>`,
                )
                .join("")}
            </details>`
          : ""
      }
    </section>
    <div class="section-head"><span class="h">알림</span></div>
    <section class="card" style="margin-top:8px;padding:0 16px">
      <p class="muted t13" style="padding:14px 0;line-height:20px">구매 요청과 막은 결제는 항상 알려요. 결제가 끝난 건 알리지 않아요. 알림은 홈 화면에 추가한 앱에서만 받을 수 있어요</p>
      <div class="divider"></div>
      ${row("이 폰에서 알림", { granted: '<span style="color:var(--ok)">켜짐</span>', denied: "꺼짐 (폰 설정에서 허용)", default: "켜기", unsupported: isStandalone() ? "이 브라우저는 안 됨" : "홈 화면 앱에서" }[notifyPermission()], notifyPermission() === "default" ? "notify" : undefined)}
      <div class="divider"></div>
      ${row("홈 화면에 추가하는 법", isStandalone() ? '<span style="color:var(--ok)">추가됨</span>' : "", "install")}
    </section>
    <div class="section-head"><span class="h">지갑 서버</span></div>
    <section class="card" style="margin-top:8px;padding:0 16px">
      ${row("연결", `${esc(app.api.mock || pair?.mock ? "데모 데이터" : (pair?.label ?? "—"))}`)}
      <div class="divider"></div>
      ${row(`${esc(currentAgent()?.name ?? "에이전트")} 계정`, (currentAgent()?.address ?? app.data.policy?.account) ? addrHtml((currentAgent()?.address ?? app.data.policy!.account)!, { short: true }) : "—")}
      <div class="divider"></div>
      <button type="button" class="list-row" data-act="repair" style="width:100%;min-height:56px;color:var(--bad)">이 폰 연결 끊고 다시 매칭</button>
    </section>
    <p class="dim t12" style="margin-top:8px;line-height:18px">폰에는 키가 없어요. 폰을 잃어버리면 지갑 서버에서 새 QR을 띄워 다시 매칭해요</p>
  </div>
  ${tabs("settings")}`;
  return {
    html,
    bind: (root) =>
      root.addEventListener("click", async (e) => {
        const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
        if (act === "face-on") {
          if (await unlock({ title: "Face ID를 켜요", closable: true })) {
            toast((await createPasskey()) ? "Face ID를 켰어요" : "켜지 못했어요");
            app.render();
          }
        }
        if (act === "pin") {
          if (await pinChange()) toast("앱 비밀번호를 바꿨어요");
        }
        if (act === "face-off") {
          // 끄는 것도 잠금 설정을 바꾸는 일이라 비밀번호(또는 Face ID)로 한 번 확인
          if (!(await unlock({ title: "Face ID를 꺼요", subtitle: "다음부터 비밀번호로만 열어요", closable: true }))) return;
          store.setPasskeyId(undefined);
          toast("Face ID를 껐어요");
          app.render();
        }
        if (act === "notify") {
          const r = await enableNotifications();
          toast(r === "granted" ? "알림을 켰어요" : "알림을 켜지 못했어요");
          app.render();
        }
        if (act === "install") {
          await installGuide({ hadPairLink: false, closable: true });
          app.render();
        }
        if (act === "repair") {
          if (!(await unlock({ title: "이 폰의 연결을 끊어요", subtitle: "새 QR로 다시 매칭해요 · 앱 비밀번호는 그대로예요", closable: true }))) return;
          store.unpair();
          location.hash = "";
          location.reload();
        }
      }),
  };
}
