// 산 것(판매자 확인서). 결제 상세 맨 위 요약 + "상세보기" 시트.
// receipt는 판매 서버 응답에서 온 값이다 (에이전트가 쓴 글이 아님). 예약 페이지는 https(또는 앱의 데모 페이지)만, 격리된 iframe으로 연다.

import type { HistoryEntry, Receipt, Task } from "../api.js";
import { openSheet } from "../app.js";
import { esc, usdc } from "../ui.js";

const KIND: Record<string, string> = { flight: "항공권", hotel: "숙박", search: "검색·비교", data: "데이터", weather: "날씨", stock: "주가", fx: "환율", news: "뉴스" };

/** 판매자 예약 페이지: https 주소, 또는 앱 안의 데모 페이지(같은 주소에서 오는 것)만 연다 */
function safeUrl(u?: string): string | undefined {
  try {
    if (!u) return undefined;
    const x = new URL(u, location.href);
    return x.protocol === "https:" || x.origin === location.origin ? x.href : undefined;
  } catch {
    return undefined;
  }
}

/** 판매자 예약 페이지를 앱 화면 안에 띄운다 (격리된 iframe). 안 보이면 새 창으로 */
function openBooking(url: string, seller: string): void {
  const host = new URL(url).host;
  const wrap = document.createElement("div");
  wrap.className = "booking-view";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-label", "예약 내역");
  wrap.innerHTML = `<div class="booking-bar">
      <button type="button" class="icon-btn" data-act="x" aria-label="닫기"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg></button>
      <div class="stack" style="align-items:center"><span class="t14" style="font-weight:600">${esc(seller)} 예약 내역</span><span class="t12 dim">${esc(host === location.host ? "데모 사이트" : host)}</span></div>
      <a class="t13 muted" href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="padding:8px 4px">새 창</a>
    </div>
    <div class="booking-body"><p class="t13 dim" style="text-align:center;margin-top:40px">예약 페이지를 불러오는 중…</p></div>`;
  const close = () => {
    wrap.remove();
  };
  wrap.querySelector('[data-act="x"]')!.addEventListener("click", close);
  document.body.appendChild(wrap);
  void fillBooking(wrap.querySelector<HTMLElement>(".booking-body")!, url, seller);
}

/**
 * 앱의 데모 페이지는 그대로 iframe으로. 판매자 페이지(ngrok)는 iframe이 요청 헤더를 못 붙여 경고 화면이 뜨므로,
 * 앱이 ngrok-skip-browser-warning 헤더로 직접 받아 스크립트 없는 격리 iframe(srcdoc)에 넣는다.
 */
async function fillBooking(body: HTMLElement, url: string, seller: string): Promise<void> {
  const frame = document.createElement("iframe");
  frame.title = `${seller} 예약 내역`;
  frame.referrerPolicy = "no-referrer";
  if (new URL(url).origin === location.origin) {
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.src = url;
    body.replaceChildren(frame);
    return;
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    const res = await fetch(url, { headers: { "ngrok-skip-browser-warning": "1" }, credentials: "omit", referrerPolicy: "no-referrer", signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(String(res.status));
    const html = (await res.text()).slice(0, 512_000);
    // 판매자 글은 남의 것: 스크립트·외부 요청 없이 (CSP + 빈 sandbox), 링크는 새 창으로
    const guard = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><base target="_blank">`;
    frame.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
    frame.srcdoc = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + guard) : guard + html;
    body.replaceChildren(frame);
  } catch {
    body.innerHTML = `<div style="text-align:center;margin-top:40px;padding:0 24px;display:flex;flex-direction:column;gap:12px;align-items:center">
      <p class="t14">예약 페이지를 불러오지 못했어요</p>
      <p class="t13 dim" style="line-height:20px">판매 서버가 꺼져 있거나 연결이 느려요. 위의 "새 창"으로 열어 볼 수 있어요</p></div>`;
  }
}

/** 결제 상세 맨 위: 무엇을 샀는지 */
export function receiptSummary(e: HistoryEntry): string {
  const r = e.receipt;
  if (!r?.title) return "";
  // 요약엔 앞의 두 줄만 (나머지는 상세보기)
  const lines = (r.lines ?? []).filter((l) => l.label !== "결제").slice(0, 2);
  return `<section class="receipt-sum" aria-label="산 것">
    <span class="t12 dim">${esc(KIND[r.kind ?? ""] ?? "산 것")} · ${esc(e.seller ?? "판매자")}가 보낸 ${isBooking(r) ? "확인서" : "결과"}</span>
    <span class="t17b">${esc(r.title)}</span>
    ${lines.map((l) => `<span class="t13 muted">${esc(l.label)} ${esc(l.value)}</span>`).join("")}
    ${r.confirmation ? `<span class="t13">${isBooking(r) ? "확인 번호" : "주문 번호"} <span class="mono">${esc(r.confirmation)}</span></span>` : ""}
    <button type="button" class="pill press" data-act="receipt" style="align-self:flex-start;margin-top:6px">${isBooking(r) ? "예약 상세보기" : "받은 내용 보기"}</button>
  </section>`;
}

const AIRPORT: Record<string, string> = { 인천: "ICN", 김포: "GMP", 하네다: "HND", 나리타: "NRT", 간사이: "KIX", 홍콩: "HKG", 김해: "PUS", 제주: "CJU" };

/** "CS101 · 12/07 10:25 인천 → 13:05 하네다" 같은 줄을 나눈다. 모양이 다르면 undefined */
function legOf(v: string): { flight: string; date: string; dep: string; from: string; arr: string; to: string } | undefined {
  const m = /^(\S+)\s*·\s*(\d{1,2}\/\d{1,2})\s+(\d{1,2}:\d{2})\s+(\S+)\s*→\s*(\d{1,2}:\d{2})\s+(\S+)$/.exec(v.trim());
  return m ? { flight: m[1]!, date: m[2]!, dep: m[3]!, from: m[4]!, arr: m[5]!, to: m[6]! } : undefined;
}

function cell(label: string, value: string, mono = false): string {
  return `<div><span>${esc(label)}</span><b class="${mono ? "mono" : ""}">${esc(value)}</b></div>`;
}

/** 티켓 모양: 항공은 탑승권처럼, 숙박은 체크인·체크아웃을 크게. 모양을 모르면 제목 + 칸 */
/** 항공·숙박만 예약(티켓). 날씨·주가 같은 데이터 구매는 결과 카드로 */
function isBooking(r: Receipt): boolean {
  return r.kind === "flight" || r.kind === "hotel";
}

/** 데이터 구매 결과: 제목과 받은 값 줄들 (티켓 모양 아님). 줄이 많으면 앞 5줄만, 나머지는 "데이터 모두 보기" */
function dataCard(r: Receipt): string {
  const lines = (r.lines ?? []).filter((l) => l.label !== "결제");
  const line = (l: { label: string; value: string }) => `<div><span>${esc(l.label)}</span><span>${esc(l.value)}</span></div>`;
  const head = lines.slice(0, 5);
  const more = lines.slice(5);
  return `<div class="data-result">
    <span class="t17b">${esc(r.title)}</span>
    ${head.length ? `<div class="receipt-lines">${head.map(line).join("")}</div>` : ""}
    ${more.length ? `<details class="data-more"><summary class="t13 muted press">데이터 모두 보기 · ${more.length}줄 더</summary><div class="receipt-lines">${more.map(line).join("")}</div></details>` : ""}
    ${r.confirmation ? `<span class="t12 dim">주문 번호 <span class="mono">${esc(r.confirmation)}</span></span>` : ""}
  </div>`;
}

function ticket(r: Receipt, seller: string): string {
  const lines = (r.lines ?? []).filter((l) => l.label !== "결제");
  const used = new Set<string>();
  let top = "";
  if (r.kind === "flight") {
    const goL = lines.find((l) => l.label === "가는 편");
    const leg = goL && legOf(goL.value);
    if (leg) {
      used.add("가는 편");
      // 항공사 이름: 확인서 제목("HSK Air HK701")에서 편명을 뺀 것, 없으면 판매자
      const carrier = r.title.includes(leg.flight) ? r.title.replace(leg.flight, "").trim() : "";
      top = `<div class="tk-row dim2"><span>${esc(carrier || seller)} · ${esc(leg.flight)}</span><span>${esc(leg.date)}</span></div>
        <div class="tk-route">
          <div><b>${esc(AIRPORT[leg.from] ?? leg.from)}</b><span>${esc(leg.from)} ${esc(leg.dep)}</span></div>
          <svg width="80" height="20" viewBox="0 0 80 20" fill="none" stroke="#8A8990" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2 10h76"/><path d="M70 5l8 5-8 5"/></svg>
          <div style="text-align:right"><b>${esc(AIRPORT[leg.to] ?? leg.to)}</b><span>${esc(leg.to)} ${esc(leg.arr)}</span></div>
        </div>`;
    }
  } else if (r.kind === "hotel") {
    const ci = lines.find((l) => l.label === "체크인");
    const co = lines.find((l) => l.label === "체크아웃");
    const near = lines.find((l) => l.label.includes("까지"));
    [ci, co, near].forEach((l) => l && used.add(l.label));
    top = `<div class="tk-name">${esc(r.title)}</div>${near ? `<div class="dim2 t13">${esc(near.label)} ${esc(near.value)}</div>` : ""}
      ${ci || co ? `<div class="tk-row" style="margin-top:14px;align-items:flex-end"><div class="tk-kv"><span>체크인</span><b>${esc(ci?.value ?? "–")}</b></div><div class="tk-kv" style="text-align:right"><span>체크아웃</span><b>${esc(co?.value ?? "–")}</b></div></div>` : ""}`;
  }
  if (!top) top = `<div class="tk-name">${esc(r.title)}</div>`;
  const rest = lines.filter((l) => !used.has(l.label));
  const cells = [...rest.map((l) => cell(l.label, l.value)), ...(r.confirmation ? [cell(r.kind === "flight" ? "예약 번호" : "확인 번호", r.confirmation, true)] : [])];
  return `<div class="ticket"><div class="tk-top">${top}</div>${cells.length ? `<div class="tk-cut"></div><div class="tk-bot">${cells.join("")}</div>` : ""}</div>`;
}

/**
 * 결제 상세의 "받은 것": 결제 거래보다 위에, 무엇을 받았는지 그대로.
 * 판매자 확인서가 있으면 정해 둔 모양(항공·숙박은 티켓, 데이터는 결과 카드), 없으면 맡긴 일 결과 중 이 결제와 이어진 것,
 * 그것도 없으면 에이전트 정리 글. 아무것도 없으면 없다고 말한다.
 */
export function receivedSection(e: HistoryEntry, task?: Task): string {
  const r = e.receipt;
  const seller = e.seller ?? "판매자";
  let body = "";
  let what = "받은 것";
  if (r?.title) {
    what = `${seller}가 보낸 ${isBooking(r) ? "확인서" : "결과"}`;
    const url = safeUrl(r.url);
    body = `${isBooking(r) ? ticket(r, seller) : dataCard(r)}${
      url ? `<button type="button" class="receipt-link" data-act="booking">${esc(seller)}${isBooking(r) ? "에서 예약 내역 확인하기" : " 페이지에서 보기"} ›</button>` : ""
    }`;
  } else {
    const res = task?.result;
    const data = res?.data?.filter((d) => d.history_id === e.id || (d.order_ref && d.order_ref === e.order_ref));
    const pick = res?.picks?.find((p) => p.chosen.history_id === e.id || (p.chosen.order_ref && p.chosen.order_ref === e.order_ref));
    if (data?.length)
      body = data
        .map((d) => dataCard({ title: d.title, lines: d.rows.map((x) => ({ label: x.name, value: x.note ? `${x.value} · ${x.note}` : x.value })) }) + (d.source ? `<span class="t12 dim" style="display:block;margin-top:6px">출처 · ${esc(d.source)}</span>` : ""))
        .join("");
    else if (pick)
      body = dataCard({ title: pick.chosen.name, lines: [...(pick.chosen.detail ? [{ label: pick.label, value: pick.chosen.detail }] : []), ...(pick.chosen.facts ?? []).map((f) => ({ label: f.label, value: f.value }))] });
    else if (res?.summary?.trim()) {
      what = "에이전트 정리";
      body = `<div class="data-result"><p class="t14" style="margin:0;line-height:22px;white-space:pre-wrap">${esc(res.summary.trim())}</p><span class="t12 dim">에이전트가 쓴 글이에요</span></div>`;
    } else body = `<p class="dim t13" style="margin:0;line-height:20px">${e.task_id ? "판매자가 보낸 내용이 아직 없어요 · 에이전트가 일을 끝내면 여기에 보여요" : "이 결제로 받은 내용이 기록에 없어요"}</p>`;
  }
  return `<section class="received" aria-label="받은 것"><span class="t13 muted">${esc(what)}</span>${body}</section>`;
}

/** receivedSection의 "예약 내역 확인하기" */
export function bindReceived(root: HTMLElement, e: HistoryEntry): void {
  const url = safeUrl(e.receipt?.url);
  root.querySelector('.received [data-act="booking"]')?.addEventListener("click", () => url && openBooking(url, e.seller ?? "판매자"));
}

export function openReceipt(e: HistoryEntry): void {
  const r: Receipt | undefined = e.receipt;
  if (!r) return;
  const url = safeUrl(r.url);
  openSheet(
    `<span class="t12 dim">${esc(KIND[r.kind ?? ""] ?? "산 것")} · ${esc(e.seller ?? "판매자")}가 보낸 ${isBooking(r) ? "확인서" : "결과"}</span>
     <div style="margin-top:12px">${isBooking(r) ? ticket(r, e.seller ?? "") : dataCard(r)}</div>
     <div class="receipt-pay"><span>사용 금액</span><span>${usdc(e.amount)} USDC</span></div>
     ${e.network_fee && Number(e.network_fee) ? `<div class="receipt-pay" style="margin-top:6px;font-size:13px"><span>네트워크 수수료</span><span class="dim">+${esc(e.network_fee)} USDC</span></div>` : ""}
     ${url ? `<button type="button" class="receipt-link" data-act="booking">${esc(e.seller ?? "판매자")}${isBooking(r) ? "에서 예약 내역 확인하기" : " 페이지에서 보기"} ›</button>` : ""}
     <div class="bottom-actions" style="padding-top:12px"><button class="btn btn-primary press" data-act="close">닫기</button></div>`,
    (sheet, close) => {
      sheet.querySelector('[data-act="close"]')?.addEventListener("click", () => void close());
      sheet.querySelector('[data-act="booking"]')?.addEventListener("click", () => url && openBooking(url, e.seller ?? "판매자"));
    },
    { label: isBooking(r) ? "예약 상세" : "받은 내용" },
  );
}
