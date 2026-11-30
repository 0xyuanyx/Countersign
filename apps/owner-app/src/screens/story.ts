// 막은 청구서 이야기: 무엇이 문제였고, 무엇으로 바뀌었고, 지갑이 무엇을 했고, 그다음 에이전트가 어떻게 했는지.
// 지갑 서버가 주는 내역(checks·code·next_action)과 같은 일의 뒤 결제만으로 만든다. 실제·데모 모두 같은 코드.

import { CODE_TEXT, type HistoryEntry, type Task } from "../api.js";
import { FIELD_LABEL } from "../app.js";
import { esc, usdc } from "../ui.js";
import { checkValue } from "./common.js";

const ORDINAL = ["첫", "두 번째", "세 번째", "네 번째", "다섯 번째", "여섯 번째"];
const FIELDS = ["payee", "amount", "chain", "token", "expiry", "signer"];

const short = (v: string) => (/^0x[0-9a-fA-F]{20,}$/.test(v) ? `${v.slice(0, 6)}…${v.slice(-4)}` : v);
/** 주소는 앞뒤가 같고 가운데만 다른 경우가 많아서, 다른 부분을 보이게 */
function addrDiff(expected: string, actual: string): string {
  if (!/^0x/.test(expected) || !/^0x/.test(actual)) return `${esc(short(expected))} → ${esc(short(actual))}`;
  let a = 0;
  while (a < expected.length && expected[a]!.toLowerCase() === actual[a]?.toLowerCase()) a++;
  let b = 0;
  while (b < expected.length - a && expected[expected.length - 1 - b]!.toLowerCase() === actual[actual.length - 1 - b]?.toLowerCase()) b++;
  const same = a >= 4 && b >= 4;
  return `<span class="mono">${esc(short(expected))}</span> → <span class="mono" style="color:var(--bad-text)">${esc(short(actual))}</span>${same ? `<br><span class="dim">앞 ${a}자·뒤 ${b}자가 같아서 눈으로는 같아 보여요</span>` : ""}`;
}

const STATE: Record<string, string> = {
  INSUFFICIENT_FUNDS: "잔액이 모자라 서명하지 않았어요",
  BALANCE_UNAVAILABLE: "잔액을 못 읽어 안전하게 서명하지 않았어요",
  TASK_PAUSED: "멈춘 일이라 서명하지 않았어요",
  POLICY_NOT_CONFIRMED: "기본 규칙을 저장하기 전이라 서명하지 않았어요",
  WALLET_PAUSED: "긴급 정지 중이라 서명하지 않았어요",
  OVER_LIMIT: "한도를 넘어서 서명하지 않았어요",
  NEEDS_OWNER_APPROVAL: "처음 보는 판매자라 주인에게 물어봤어요",
  OWNER_REJECTED: "내가 거절해서 서명하지 않았어요",
};

export type Story = { title: string; rows: { k: string; v: string }[] };

/** 거절된 결제 하나의 이야기. 거절이 아니면 undefined */
export function storyOf(e: HistoryEntry, history: HistoryEntry[], task?: Task): Story | undefined {
  if (e.status !== "rejected" && e.status !== "failed") return undefined;
  const rows: { k: string; v: string }[] = [];
  const bad = e.checks?.find((c) => c.result === "mismatch");
  const what = CODE_TEXT[e.code ?? ""]?.title ?? e.reason ?? "청구서를 확인하지 못했어요";
  rows.push({ k: "무엇이 문제", v: esc(what) });
  if (bad && (bad.expected || bad.actual)) {
    const label = FIELD_LABEL[bad.field] ?? bad.field;
    rows.push({
      k: "무엇이 바뀜",
      v: bad.expected && bad.actual ? `${esc(label)} ${addrDiff(checkValue(bad.field, bad.expected), checkValue(bad.field, bad.actual))}` : `${esc(label)} ${esc(short(bad.actual ?? bad.expected ?? ""))}`,
    });
  } else if (e.code === "OVER_LIMIT" && e.reason) rows.push({ k: "무엇이 넘침", v: esc(e.reason) });
  const at = bad ? FIELDS.indexOf(bad.field) : -1;
  rows.push({
    k: "지갑이 한 일",
    v: esc(STATE[e.code ?? ""] ?? (at >= 0 ? `${ORDINAL[at]} 칸(${FIELD_LABEL[bad!.field] ?? bad!.field})에서 멈추고 서명하지 않았어요` : "서명하지 않았어요")) + (e.code === "NEEDS_OWNER_APPROVAL" ? "" : " · 돈은 나가지 않았어요"),
  });
  // 그다음: 같은 일에서 이 뒤에 결제된 것 → 에이전트가 새 청구서로 다시 결제
  const later = e.task_id ? history.filter((x) => x.task_id === e.task_id && x.at >= e.at && x.id !== e.id).sort((a, b) => a.at - b.at) : [];
  const paid = later.find((x) => x.status === "paid" || x.status === "confirming");
  if (paid) {
    const sameSeller = paid.seller && paid.seller === e.seller;
    rows.push({
      k: "그다음",
      v: `에이전트가 ${sameSeller ? "진짜 판매자에게 새 청구서를 받아" : `${esc(paid.seller ?? "다른 판매자")}로 바꿔서`} ${usdc(paid.amount)} USDC를 결제했어요${paid.at > e.at ? ` <span class="dim">(${paid.at - e.at}초 뒤)</span>` : ""}`,
    });
  } else if (task && (task.status === "open" || task.status === "working")) rows.push({ k: "그다음", v: "에이전트가 새 청구서를 받는 중이에요" });
  else if (e.code === "INSUFFICIENT_FUNDS") rows.push({ k: "그다음", v: "입금하면 에이전트가 다시 시도할 수 있어요" });
  else if (task) rows.push({ k: "그다음", v: "이 판매자로는 결제하지 않고 일을 끝냈어요" });
  return { title: `막은 청구서 · ${e.seller ?? "판매자"}${e.amount ? ` ${usdc(e.amount)} USDC` : ""}`, rows };
}

export function storyHtml(s: Story, link?: string): string {
  return `<${link ? `a href="${esc(link)}"` : "div"} class="story press">
    <span class="t13" style="color:var(--bad-text);font-weight:500">${esc(s.title)}</span>
    <dl>${s.rows.map((r) => `<dt>${esc(r.k)}</dt><dd>${r.v}</dd>`).join("")}</dl>
  </${link ? "a" : "div"}>`;
}

/** 한 일에서 막은 청구서들 (내가 거절한 것·물어보는 중인 것은 빼고) */
export function taskStories(entries: HistoryEntry[], history: HistoryEntry[], task?: Task): string {
  return entries
    .filter((e) => e.status === "rejected" && e.code !== "OWNER_REJECTED")
    .sort((a, b) => a.at - b.at)
    .map((e) => {
      const s = storyOf(e, history, task);
      return s ? storyHtml(s, `#/p/${e.id}`) : "";
    })
    .join("");
}
