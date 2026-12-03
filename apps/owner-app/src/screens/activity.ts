// 내역: 맡긴 일 단위로 시간순. 누르면 그 일에서 생긴 결제가 펼쳐지고 다시 접힌다. 진행 중인 일은 기본으로 펼침.
// 대조 띠는 거절 행에만 (결제된 행은 띠 없이 깔끔하게).

import type { HistoryEntry, Task } from "../api.js";
import { app, strip, type Screen } from "../app.js";
import { dayLabel, esc, hhmm, ic, usdc } from "../ui.js";
import { entryTitle, isSafe, offlineBanner, sellersLine, taskShown, taskText, shortReason, spentOf, tabs } from "./common.js";
import { openReceipt } from "./receipt.js";
import { resultBlock } from "./result.js";
import { taskStories } from "./story.js";

type Group = { key: string; at: number; title: string; task?: Task; entries: HistoryEntry[] };

function groups(): Group[] {
  const { history, tasks } = app.data;
  const byTask = new Map<string, Group>();
  for (const t of tasks) byTask.set(t.id, { key: t.id, at: t.created_at, title: taskText(t.text), task: t, entries: [] });
  const loose: Group[] = [];
  for (const e of history) {
    const tid = e.task_id ?? tasks.find((t) => t.order_refs.includes(e.order_ref))?.id;
    const g = tid ? byTask.get(tid) : undefined;
    if (g) g.entries.push(e);
    else loose.push({ key: `e:${e.id}`, at: e.at, title: e.kind === "withdraw" ? "주인 계정으로 출금" : (e.purpose ?? e.seller ?? "결제"), entries: [e] });
  }
  return [...byTask.values(), ...loose].sort((a, b) => b.at - a.at);
}

function sum(es: HistoryEntry[]): number {
  return es.reduce((s, e) => s + spentOf(e), 0);
}

function paymentTotal(entries: HistoryEntry[]): string {
  const simulated = sum(entries.filter((e) => e.simulated));
  const live = sum(entries.filter((e) => !e.simulated));
  if (app.api.mock) return `샘플 ${(live + simulated).toFixed(2)} USDC`;
  if (simulated > 0) return `${live > 0 ? `결제 ${live.toFixed(2)} · ` : ""}모의 ${simulated.toFixed(2)} USDC`;
  return `${live.toFixed(2)} USDC`;
}

/** 맨 위 오늘 합계: 실제·모의를 합쳐 'X USDC 씀'. 누르면 작은 상자에 나눠서 (한도는 모의도 포함) */
let spendOpen = false;
function todaySpend(entries: HistoryEntry[]): string {
  const simulated = sum(entries.filter((e) => e.simulated));
  const live = sum(entries.filter((e) => !e.simulated));
  return `<span class="spend-wrap">
    <button type="button" class="spend-btn" data-act="spend" aria-expanded="${spendOpen}">${(live + simulated).toFixed(2)} USDC 씀${ic.info()}</button>
    ${
      spendOpen && app.api.mock
        ? `<div class="spend-pop" role="dialog" aria-label="오늘 쓴 돈">
        <div class="spend-line"><span>체험용 샘플 결제</span><span>${(live + simulated).toFixed(2)} USDC</span></div>
        <p class="dim t12">예시 값이에요 · 진짜 USDC는 오가지 않고 지갑 서버·HSP도 부르지 않아요</p>
      </div>`
        : spendOpen
        ? `<div class="spend-pop" role="dialog" aria-label="오늘 쓴 돈">
        <div class="spend-line"><span>실제 결제</span><span>${live.toFixed(2)} USDC</span></div>
        <div class="spend-line"><span>모의 결제</span><span>${simulated.toFixed(2)} USDC</span></div>
        <p class="dim t12">모의 결제는 잔액에서 빠지지 않지만 한도에는 포함돼요</p>
      </div>`
        : ""
    }
  </span>`;
}

function groupStatus(g: Group): { dot: string; text: string; open: boolean } {
  const paid = sum(g.entries);
  const blocked = g.entries.filter((e) => e.status === "rejected").length;
  const pending = g.entries.some((e) => e.status === "pending" && app.data.requests.some((r) => r.id === e.request_id));
  const confirming = g.entries.filter((e) => e.status === "confirming");
  const liveConfirming = confirming.filter((e) => !e.simulated);
  const st = g.task?.status;
  if (pending) return { dot: "ask", text: "결제 전에 물어보는 중", open: true };
  if (confirming.length && !liveConfirming.length) return { dot: "ask", text: "모의 결제 확인 중", open: true };
  if (liveConfirming.length && liveConfirming.every(isSafe))
    return { dot: "ask", text: "결제 안전 · HSP 확정 기다리는 중", open: true };
  if (liveConfirming.length) return { dot: "ask", text: "결제 확인 중 · 돈이 나갔을 수 있어요", open: true };
  if (st === "open" || st === "working") return { dot: "ask", text: `진행 중${blocked ? ` · ${blocked}건 막음` : ""}`, open: true };
  if (st === "cancelled") return { dot: "off", text: "그만둠", open: false };
  if (st === "paused") return { dot: "ask", text: "멈춤", open: true };
  if (paid > 0) return { dot: "", text: `끝 · ${blocked ? `${blocked}건 막음 · ` : ""}${paymentTotal(g.entries)}`, open: false };
  const last = g.entries[0];
  if (st === "failed" || (last && last.status !== "paid")) return { dot: "bad", text: `못 함${last ? ` · ${shortReason(last)}` : ""}`, open: false };
  return { dot: "off", text: "아직 결제 없음", open: false };
}

function row(e: HistoryEntry): string {
  const rej = e.status !== "paid" && e.status !== "confirming";
  return `<a href="#/p/${esc(e.id)}" class="pay-row ${rej ? "rej" : ""} ${!app.animated.has(`row:${e.id}`) && e.status === "rejected" && Date.now() / 1000 - e.at < 30 ? "flash" : ""}">
    <span class="stack"><span class="t15" style="font-weight:500">${esc(entryTitle(e))}</span><span class="dim t13 ellipsis" style="${e.status === "rejected" ? "color:var(--bad-text)" : ""}">${hhmm(e.at)} · ${esc(shortReason(e))}</span></span>
    <span style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex:none">
      <span class="t15" style="${rej ? "color:var(--fg3)" : ""}">${rej ? "" : "−"}${usdc(e.amount)}</span>
      ${e.simulated && e.status === "paid" ? '<span class="dim t12">모의 결제 완료</span>' : ""}
      ${rej ? strip(e, { size: "mini" }) : ""}
    </span>
  </a>`;
}

export function activity(): Screen {
  const gs = groups();
  const today = gs.filter((g) => dayLabel(g.at) === "오늘");
  const todayTotal = todaySpend(app.data.history.filter((e) => dayLabel(e.at) === "오늘"));
  // 날짜별로 나눈다
  const sections = new Map<string, Group[]>();
  for (const g of gs) {
    const k = dayLabel(g.at);
    sections.set(k, [...(sections.get(k) ?? []), g]);
  }
  const groupHtml = (g: Group) => {
    const s = groupStatus(g);
    const waiting = g.task && (g.task.status === "open" || g.task.status === "working") && !g.entries.some((e) => e.status === "paid");
    const entries = [...g.entries].sort((a, b) => a.at - b.at);
    const focus = app.focusTask === g.key;
    return `<details class="task ${focus ? "flash-once" : ""}" data-k="${esc(g.key)}" id="g-${esc(g.key)}" ${s.open || focus ? "open" : ""}>
      <summary>
        <span class="time">${hhmm(g.at)}</span>
        <span class="stack"><span class="t15 ellipsis" style="font-weight:500">${esc(g.title)}</span><span class="t13 muted" style="display:flex;align-items:center;gap:6px"><span class="dot ${s.dot}" style="width:6px;height:6px"></span>${esc(s.text)}</span></span>
        <span class="chev">${ic.chevD()}</span>
      </summary>
      <div class="body">
        ${g.task && (taskText(g.task.text).length > 24 || taskShown(g.task.text).sellers) ? promptBlock(g.task) : ""}
        ${g.task?.result ? `<div class="task-result">${resultBlock(g.task.result, app.data.history, g.key)}</div>` : ""}
        ${taskStories(entries, app.data.history, g.task)}
        ${entries.map(row).join("")}
        ${waiting ? `<span class="dim t13" style="padding:4px 0">에이전트가 청구서를 받는 중</span>` : ""}
        ${!entries.length && !waiting ? `<span class="dim t13" style="padding:4px 0">결제 없음</span>` : ""}
      </div>
    </details>`;
  };
  const html = `
    <div class="screen with-tabs">
      <div class="topbar"><h1 class="title-md">결제 내역</h1><span class="live"><span class="dot ${app.data.offline ? "off" : ""}" style="width:6px;height:6px"></span>${app.data.offline ? "끊김" : "실시간"}</span></div>
      ${offlineBanner()}
      <div style="display:flex;justify-content:space-between;margin-top:16px;font-size:13px" class="muted">
        <span>오늘 · 맡긴 일 ${today.filter((g) => g.task).length}개</span>${todayTotal}
      </div>
      <div style="margin-top:4px">
        ${
          gs.length
            ? [...sections.entries()]
                .map(([day, list], i) => `${i > 0 || day !== "오늘" ? `<div class="t13 dim" style="margin-top:${i > 0 ? 20 : 14}px">${esc(day)}</div>` : ""}${list.map(groupHtml).join("")}`)
                .join("")
            : `<div class="empty-state"><span class="t15" style="font-weight:500">아직 결제가 없어요</span><span class="dim t13" style="line-height:20px">아래 입력칸에 할 일을 적으면<br>에이전트가 결제할 때마다 여기 보여요</span></div>`
        }
      </div>
    </div>
    ${tabs("activity")}`;
  app.data.history.forEach((e) => app.animated.add(`row:${e.id}`));
  const focus = app.focusTask;
  return {
    html,
    bind: (root) => {
      root.addEventListener("click", (ev) => {
        // 합계를 누르면 상자를 열고 닫는다. 상자 바깥을 누르면 닫는다
        const spend = (ev.target as HTMLElement).closest("[data-act='spend']");
        if (spend || (spendOpen && !(ev.target as HTMLElement).closest(".spend-pop"))) {
          spendOpen = !!spend && !spendOpen;
          app.render();
          if (spend) return;
        }
        const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-receipt]");
        const en = b && app.data.history.find((x) => x.id === b.dataset.receipt);
        if (en) openReceipt(en);
      });
      if (!focus) return;
      app.focusTask = undefined;
      const el = root.querySelector<HTMLDetailsElement>(`[data-k="${CSS.escape(focus)}"]`);
      if (el) {
        el.open = true;
        requestAnimationFrame(() => el.scrollIntoView({ block: "center" }));
      }
    },
  };
}

/** 펼친 일의 내 글: 길면 3줄에서 접어 두고 누르면 펼친다. 추천 작업이 붙인 판매처 목록은 "N곳" 한 줄로 */
function promptBlock(t: Task): string {
  const text = taskText(t.text);
  const body =
    text.length <= 90
      ? `<p class="task-prompt">${esc(text)}</p>`
      : `<details class="prompt-fold" data-k="prompt-a:${esc(t.id)}"><summary class="press"><span class="task-prompt prompt-text">${esc(text)}</span><span class="t12 dim prompt-more"></span></summary></details>`;
  return body + sellersLine(t.text);
}
