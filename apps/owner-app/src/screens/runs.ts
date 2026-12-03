// 실제 실행 기록: PIN·매칭 없이 여는 읽기 전용 화면.
// 지갑 서버를 부르지 않는다. 아래 값은 모두 공개 탐색기에서 다시 확인할 수 있는 실제 기록이다 (README "Recorded on HSK Chain" 표와 같은 건).
// 체험용 샘플(MockOwnerApi)과 섞이지 않게 이 화면에는 예시 값을 넣지 않는다.

import { esc, ic } from "../ui.js";

const root = () => document.getElementById("app")!;

const SEPOLIA = "https://eth-sepolia.blockscout.com";
const HSK_TEST = "https://testnet-explorer.hskchain.net";
const HSK_MAIN = "https://hsk.blockscout.com";

const PAID = {
  seller: "호텔 에이전트",
  amount: "4.800961",
  from: "0xcb44eA0E121A4618Bb07b7c8316C0D89973F81B4",
  to: "0x928eD053E0a0E3aF6795ac081Af57fbC759Cd984",
  sepoliaTx: "0x1eba0b3354ff7fb0f5505183a4a69e6b0f11b6d0925a91161c5c5657e7c29077",
  sepoliaBlock: "12256613",
  hskTestTx: "0x76691def56f0085661a568c2642e99902a679a8635354f2b5bba86c787af5b3f",
  hskMainTx: "0x120d0c819323f20a36e7b7d42f3b9ba4914276791ec9297ca10ac8c7df78f332",
  registryTest: "0xb811f8bD9C6D6987009f56bc4796fE794a744290",
  registryMain: "0x32FBAD79912e4B0e7465bD63E06A536F1f841097",
};

const short = (v: string) => `${v.slice(0, 6)}…${v.slice(-4)}`;
const link = (href: string, text: string) =>
  `<a href="${esc(href)}" target="_blank" rel="noopener" class="mono" style="color:var(--addr);text-decoration:none">${esc(text)} ↗</a>`;

function step(n: number, title: string, body: string, tone: "ok" | "bad" | "idle" = "ok"): string {
  const color = tone === "ok" ? "var(--ok)" : tone === "bad" ? "var(--bad)" : "var(--fg3)";
  return `<li style="display:flex;gap:12px;padding:12px 0;border-top:1px solid var(--line-soft)">
    <span style="flex:none;width:22px;height:22px;border-radius:11px;border:1.5px solid ${color};color:${color};font-size:12px;display:inline-flex;align-items:center;justify-content:center">${n}</span>
    <div style="min-width:0;flex:1">
      <div style="font-weight:600;font-size:15px">${title}</div>
      <div class="t13" style="color:var(--fg2);line-height:20px;margin-top:3px">${body}</div>
    </div>
  </li>`;
}

function realTag(): string {
  return `<span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--ok);padding:4px 10px;border-radius:8px;background:rgba(0,200,150,0.12)">실제 실행 기록</span>`;
}

function paidCard(): string {
  return `<section class="card" style="margin-top:16px;padding:16px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">${realTag()}<span class="t13 dim">12/02 21:07 KST</span></div>
    <h2 style="margin:12px 0 2px;font-size:19px;font-weight:600">${PAID.seller} ${PAID.amount} USDC · 결제됨</h2>
    <p class="t13 dim" style="margin:0 0 6px;line-height:20px">HSP 주문 → 서명 → Sepolia 결제 → HSK 증빙 · 한 주문을 끝까지 따라가요</p>
    <ol style="list-style:none;margin:0;padding:0">
      ${step(1, "HSP 주문", `HSP Agentic Payment(QA)에 판매자가 만든 주문 · 테스트 USDC, Ethereum Sepolia`)}
      ${step(2, "지갑 대조 → 서명", `받는 주소·금액·체인·토큰·만료·서명자 여섯 칸이 정책·주문과 같아서 signer가 EIP-3009 서명`)}
      ${step(3, "Sepolia 결제", `transferWithAuthorization · <span class="mono">${short(PAID.from)}</span> → <span class="mono">${short(PAID.to)}</span> · 블록 ${PAID.sepoliaBlock}<br>${link(`${SEPOLIA}/tx/${PAID.sepoliaTx}`, short(PAID.sepoliaTx))}`)}
      ${step(4, "HSK 테스트넷 증빙", `EvidenceRegistry <span class="mono">${short(PAID.registryTest)}</span>에 record · 12/02 21:24 KST<br>${link(`${HSK_TEST}/tx/${PAID.hskTestTx}`, short(PAID.hskTestTx))}`)}
      ${step(5, "HSK 메인넷 증빙", `EvidenceRegistry <span class="mono">${short(PAID.registryMain)}</span>에 같은 기록 · 12/03 04:03 KST · 컨트랙트가 에이전트 서명을 메인넷에서 다시 검증<br>${link(`${HSK_MAIN}/tx/${PAID.hskMainTx}`, short(PAID.hskMainTx))}`)}
    </ol>
  </section>`;
}

const REFUSED = {
  orderRef: "693d57c4-8e0e-48d4-bf76-704e04808feb",
  retryRef: "b3bf0d55-2950-412a-bcc1-7f3de6248043",
  expected: "0x928CED58e2b79aA60ACd3Df2F3cA2037C92E1978",
  actual: "0x000000000000000000000000000000000000dEaD",
};

function refusedCard(): string {
  const row = (k: string, v: string, bad = false) =>
    `<div style="display:flex;justify-content:space-between;gap:12px;padding:3px 0"><span>${k}</span><span class="mono" style="text-align:right;${bad ? "color:var(--bad-text)" : ""}">${v}</span></div>`;
  return `<section class="card" style="margin-top:12px;padding:16px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">${realTag()}<span class="t13 dim">12/02 21:11 KST</span></div>
    <h2 style="margin:12px 0 2px;font-size:19px;font-weight:600">항공 에이전트 4.2 USDC · 서명 전에 거절</h2>
    <p class="t13 dim" style="margin:0 0 6px;line-height:20px"><span class="mono" style="color:var(--bad-text)">PAYEE_MISMATCH</span> · 위 결제와 같은 에이전트 계정, 4분 뒤 · 받는 주소만 바뀐 주문</p>
    <ol style="list-style:none;margin:0;padding:0">
      ${step(1, "HSP 주문", `HK701 12월 7~8일 왕복 항공권 · 판매자 이름은 늘 쓰던 flight-agent, 주문의 받는 주소만 다름<br>주문 <span class="mono">${short(REFUSED.orderRef)}</span>`)}
      ${step(2, "지갑 대조", `<div class="t13" style="margin-top:2px">
        ${row("받는 주소 (정책)", short(REFUSED.expected))}
        ${row("받는 주소 (주문)", short(REFUSED.actual), true)}
        ${row("금액 · 체인 · 토큰 · 만료", "일치")}
      </div>여섯 칸 중 받는 주소가 달라서 <span class="mono" style="color:var(--bad-text)">PAYEE_MISMATCH</span>`, "bad")}
      ${step(3, "서명 없음 · 송금 없음", `signer까지 가지 않았어요. 그래서 이 거절에는 체인 기록이 없어요 · 0 USDC<br>12초 뒤 다시 만든 주문(<span class="mono">${short(REFUSED.retryRef)}</span>)도 같은 이유로 거절`, "idle")}
    </ol>
  </section>`;
}

const VAULT = {
  address: "0x62aeE9C85Ef57Be211fd535af3ed223aeb55897E",
  agent: "0xcb44eA0E121A4618Bb07b7c8316C0D89973F81B4",
  seller: "0xc93513b70992e33b10Da919BFaC14405DA8D07F7",
  amount: "2.000601",
  orderRef: "4be992c5-5f0c-4c3d-be40-5dd8e868e1bd",
  spendTx: "0x822352df98315485d864a8f901a539e3eec1505a7af685be0bdc98f63c64992a",
  sepoliaTx: "0x7df443a114612914a02f5fd5ae07244d5cba16612b723cb10b046bb2114f95b5",
  refusedRef: "8e38f9c7-da3b-40bf-b803-dbcbae8b8060",
};

function vaultHead(): string {
  return `<div style="margin-top:20px;display:flex;align-items:baseline;justify-content:space-between;gap:8px">
    <h2 style="margin:0;font-size:16px;font-weight:600">체인 위 한도 금고 확인 · 12/03</h2>
    <span class="t12 dim">선택 기능 · 기본 꺼짐</span>
  </div>
  <p class="t13 dim" style="margin:4px 0 0;line-height:20px">HSK 테스트넷 SpendingVault <span class="mono">${short(VAULT.address)}</span> · 금고는 한도만 확인·차감하고, USDC는 HSP로 움직여요</p>`;
}

function vaultPaidCard(): string {
  return `<section class="card" style="margin-top:12px;padding:16px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">${realTag()}<span class="t13 dim">12/03 11:44 KST</span></div>
    <h2 style="margin:12px 0 2px;font-size:19px;font-weight:600">${VAULT.amount} USDC · 금고 차감 뒤 결제됨</h2>
    <p class="t13 dim" style="margin:0 0 6px;line-height:20px">HSP 주문 → 금고 확인·차감 → 서명 → Sepolia 결제 · 1회 한도 5 안</p>
    <ol style="list-style:none;margin:0;padding:0">
      ${step(1, "HSP 주문", `2 USDC 주문 <span class="mono">${short(VAULT.orderRef)}</span> · 지갑 대조 여섯 칸 통과`)}
      ${step(2, "HSK 테스트넷 금고 차감", `signer가 서명 직전에 금고의 남은 한도를 읽고 spend로 ${VAULT.amount} tUSD 차감 · 11:44:08<br>${link(`${HSK_TEST}/tx/${VAULT.spendTx}`, short(VAULT.spendTx))}`)}
      ${step(3, "서명 → Sepolia 결제", `차감이 성공한 뒤에만 EIP-3009 서명 · 28초 뒤 같은 에이전트 계정 <span class="mono">${short(VAULT.agent)}</span>에서 판매자 <span class="mono">${short(VAULT.seller)}</span>로 ${VAULT.amount} USDC · 11:44:36<br>${link(`${SEPOLIA}/tx/${VAULT.sepoliaTx}`, short(VAULT.sepoliaTx))}`)}
    </ol>
  </section>`;
}

function vaultRefusedCard(): string {
  return `<section class="card" style="margin-top:12px;padding:16px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">${realTag()}<span class="t13 dim">12/03 KST</span></div>
    <h2 style="margin:12px 0 2px;font-size:19px;font-weight:600">6 USDC · 금고 한도로 서명 전에 거절</h2>
    <p class="t13 dim" style="margin:0 0 6px;line-height:20px"><span class="mono" style="color:var(--bad-text)">ONCHAIN_LIMIT</span> · 금고의 1회 한도 5를 넘는 주문</p>
    <ol style="list-style:none;margin:0;padding:0">
      ${step(1, "HSP 주문", `6 USDC 주문 <span class="mono">${short(VAULT.refusedRef)}</span>`)}
      ${step(2, "금고 확인", `금고에서 읽은 1회 한도 5 USDC보다 커서 <span class="mono" style="color:var(--bad-text)">ONCHAIN_LIMIT</span>`, "bad")}
      ${step(3, "차감 없음 · 서명 없음 · 송금 없음", `금고에서 빼지 않았고 signer도 서명하지 않았어요 · 0 USDC`, "idle")}
    </ol>
  </section>`;
}

function hspHead(): string {
  return `<h2 style="margin:28px 0 0;font-size:16px;font-weight:600">HSP 결제와 HSK 증빙 · 12/02</h2>`;
}

/** 실제 실행 기록을 보여 준다. 닫으면 끝난다 */
export function realRuns(): Promise<void> {
  return new Promise((resolve) => {
    const prevScroll = window.scrollY;
    root().innerHTML = `
    <div class="screen">
      <div class="topbar">
        <button class="icon-btn" data-act="back" aria-label="닫기">${ic.close()}</button>
        <span></span>
      </div>
      <h1 class="title-md" style="margin-top:20px">실제 실행 기록</h1>
      <p class="muted" style="margin-top:8px;line-height:22px">실제 HSP 결제 2건과 서명 전에 막은 주문 2건 · 링크는 모두 공개 탐색기예요</p>
      ${vaultHead()}
      ${vaultPaidCard()}
      ${vaultRefusedCard()}
      ${hspHead()}
      ${paidCard()}
      ${refusedCard()}
      <p class="t13 dim" style="margin-top:16px;line-height:20px">이 화면은 지갑 서버에 연결하지 않고 기록만 보여 줘요. 앱의 "체험용 샘플"은 예시 값이라 이 기록과 달라요</p>
      <div class="bottom-actions">
        <button class="btn btn-ghost" data-act="back">돌아가기</button>
      </div>
    </div>`;
    window.scrollTo(0, 0);
    const onClick = (e: Event) => {
      if (!(e.target as HTMLElement).closest("[data-act=back]")) return;
      root().removeEventListener("click", onClick);
      window.scrollTo(0, prevScroll);
      resolve();
    };
    root().addEventListener("click", onClick);
  });
}
