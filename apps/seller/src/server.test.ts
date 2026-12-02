import { HspError, KNOWN_USDC, MockHsp, type ChainTransferReader, type TransferFinality } from "@countersign/hsp";
import type { Address } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { createSeller, listenSeller } from "./server.js";
import { FLIGHT_AGENT_ITEMS } from "./catalog.js";

/** HSP가 결제 조회에 상태 대신 오류(QA의 30001·10003)를 줄 때 판매 서버가 체인 finalized로 입금을 확인하는지 */
const USDC = KNOWN_USDC[133]! as Address;
const PAY_TO = "0x00000000000000000000000000000000000000a1" as Address;
const PAYER = "0x00000000000000000000000000000000000000b2" as Address;
const TX1 = `0x${"1".repeat(64)}`;
const TX2 = `0x${"2".repeat(64)}`;
const NOW = 1_800_000_000;

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function start(chainResult: (tx: string) => TransferFinality, withChain = true) {
  const hsp = new MockHsp({ chainId: 133, token: USDC });
  const calls: unknown[][] = [];
  const chain: ChainTransferReader = { transferFinality: async (...a) => (calls.push(a), chainResult(a[1])) };
  let url = "";
  const srv = createSeller({
    hsp,
    name: "flight-agent",
    payTo: PAY_TO,
    chainId: 133,
    token: USDC,
    catalog: [{ sku: "item", name: "item", price: "0.10" }],
    publicUrl: () => url,
    now: () => NOW,
    ...(withChain && { chain }),
  });
  url = await listenSeller(srv, 0);
  closers.push(() => srv.close());
  const post = async (path: string, body: unknown) => {
    const r = await fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  // HSP 확정 단계 오류 흉내
  hsp.queryPayment = async () => {
    throw new HspError("query_payment", "BAD_RESPONSE", "gateway code 30001: payment invalid");
  };
  const order = async () => {
    const o = (await post("/orders", { sku: "item" })).json;
    const raw = await hsp.getOrder(o.order_ref);
    return { order_ref: o.order_ref as string, payment_id: raw.payment_request_id! };
  };
  const setQuery = (fn: MockHsp["queryPayment"]) => {
    hsp.queryPayment = fn;
  };
  return { post, order, calls, setQuery };
}

const ok = (over: Partial<Extract<TransferFinality, { state: "finalized" }>> = {}): TransferFinality => ({
  state: "finalized",
  value: 100_000n,
  from: PAYER,
  blockTime: NOW + 30,
  ...over,
});

describe("판매 서버: HSP 오류일 때 체인 finalized로 납품", () => {
  it("finalized·이 판매자 주소·금액·주문 뒤 거래면 납품하고 verified_by=chain", async () => {
    const s = await start(() => ok());
    const o = await s.order();
    const d = await s.post("/deliver", { ...o, tx_hash: TX1 });
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    expect(d.json).toMatchObject({ ok: true, verified_by: "chain", tx_hash: TX1 });
    // 받는 주소·토큰은 판매자 자기 기록에서 넘긴다
    expect(s.calls[0]!.slice(2, 4)).toEqual([USDC, PAY_TO]);
  });

  it.each([
    ["아직 finalized 전", () => ({ state: "not_final" }) as TransferFinality, "최종 확정 전"],
    ["실패한 거래", () => ({ state: "reverted" }) as TransferFinality, "실패한 거래"],
    ["이 판매자 주소로 간 USDC가 없음", () => ({ state: "no_transfer" }) as TransferFinality, "USDC가 없음"],
    ["금액이 모자람", () => ok({ value: 99_999n }), "적게 들어옴"],
    ["주문보다 먼저 있던 거래", () => ok({ blockTime: NOW - 1 }), "먼저 있던 거래"],
  ])("%s → 402, 납품 안 함", async (_l, res, msg) => {
    const s = await start(res);
    const o = await s.order();
    const d = await s.post("/deliver", { ...o, tx_hash: TX1 });
    expect(d.status).toBe(402);
    expect(d.json.error).toContain(msg);
  });

  it("tx_hash가 없으면 402", async () => {
    const s = await start(() => ok());
    const d = await s.post("/deliver", await s.order());
    expect(d.status).toBe(402);
    expect(d.json.error).toContain("tx_hash");
  });

  it("한 거래로 두 주문을 받을 수 없다", async () => {
    const s = await start(() => ok());
    const a = await s.order();
    const b = await s.order();
    expect((await s.post("/deliver", { ...a, tx_hash: TX1 })).status).toBe(200);
    const d = await s.post("/deliver", { ...b, tx_hash: TX1 });
    expect(d.status).toBe(402);
    expect(d.json.error).toContain("다른 주문");
    expect((await s.post("/deliver", { ...b, tx_hash: TX2 })).status).toBe(200);
  });

  it("체인 확인기가 없으면(mock) 예전처럼 402", async () => {
    const s = await start(() => ok(), false);
    const d = await s.post("/deliver", { ...(await s.order()), tx_hash: TX1 });
    expect(d.status).toBe(402);
    expect(s.calls).toHaveLength(0);
  });

  it("다른 주문의 payment_id면 체인을 보기 전에 402", async () => {
    const s = await start(() => ok());
    const o = await s.order();
    const d = await s.post("/deliver", { ...o, payment_id: "someone-else", tx_hash: TX1 });
    expect(d.status).toBe(402);
    expect(s.calls).toHaveLength(0);
  });
});

describe("취급 범위 밖 조건은 주문 전에 거절 (HSP 주문도 수수료도 없음)", () => {
  it("항공권 에이전트: 부산행 검색은 422, 도쿄행은 주문이 만들어지고 예약 번호로도 주문된다", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    let created = 0;
    const orig = hsp.createOrder.bind(hsp);
    hsp.createOrder = async (a) => (created++, orig(a));
    const srv = createSeller({ hsp, name: "flight-agent", payTo: PAY_TO, chainId: 133, token: USDC, catalog: FLIGHT_AGENT_ITEMS, shop: { nowMs: () => Date.parse("2026-12-01T03:00:00Z") } });
    const url = await listenSeller(srv, 0);
    closers.push(() => srv.close());
    const post = async (body: unknown) => {
      const r = await fetch(`${url}/orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as Record<string, any> };
    };
    const no = await post({ sku: "flight-search", conditions: { to: "부산", depart_date: "2026-12-14", return_date: "2026-12-15" } });
    expect(no.status).toBe(422);
    expect(no.json).toMatchObject({ ok: false, charged: false });
    expect(created).toBe(0);
    const yes = await post({ sku: "flight-search", conditions: { to: "도쿄", depart_date: "2026-12-14", return_date: "2026-12-15" } });
    expect(yes.status).toBe(201);
    const book = await post({ sku: "fl-HK701-20261214-20261215" });
    expect(book.json).toMatchObject({ price: "4.2" });
    expect(created).toBe(2);
  });
});

describe("판매 서버: HSP가 안전 확인이라고 해도 체인 거래와 대조한 뒤 납품", () => {
  async function safeSeller(res: TransferFinality, txHash: string | undefined = TX1) {
    const s = await start(() => res);
    const o = await s.order();
    return { s, o, txHash };
  }
  it.each([
    ["거래에 이 판매자 주소 USDC가 없음", { state: "no_transfer" } as TransferFinality, 402, "체인 대조 실패"],
    ["실패한 거래", { state: "reverted" } as TransferFinality, 402, "실패한 거래"],
    ["금액 모자람", { state: "not_final", value: 99_999n, from: PAYER, blockTime: NOW + 5 } as TransferFinality, 402, "적게"],
    ["finalized 전이어도 거래가 맞으면 납품", { state: "not_final", value: 100_000n, from: PAYER, blockTime: NOW + 5, confirmations: 1 } as TransferFinality, 200, ""],
  ])("%s", async (_l, res, code, msg) => {
    const { s, o } = await safeSeller(res);
    s.setQuery(async () => ({ status: "payment-safe", order_ref: o.order_ref, payment_id: o.payment_id, tx_hash: TX1 }));
    const d = await s.post("/deliver", o);
    expect(d.status, JSON.stringify(d.json)).toBe(code);
    if (msg) expect(d.json.error).toContain(msg);
    else expect(d.json).toMatchObject({ verified_by: "hsp", tx_hash: TX1 });
  });
});

describe("판매 서버: HSP 안전 확인 전이라도 체인에 블록이 3개 이상 쌓이면 납품", () => {
  it.each([
    [3, 200],
    [2, 402],
  ])("블록 %i개 → %i", async (confirmations, code) => {
    const s = await start(() => ({ state: "not_final", value: 100_000n, from: PAYER, blockTime: NOW + 5, confirmations }));
    const o = await s.order();
    s.setQuery(async () => ({ status: "submitted", order_ref: o.order_ref, payment_id: o.payment_id }));
    const d = await s.post("/deliver", { ...o, tx_hash: TX1 });
    expect(d.status, JSON.stringify(d.json)).toBe(code);
    if (code === 200) expect(d.json).toMatchObject({ verified_by: "chain", tx_hash: TX1 });
    else expect(d.json.error).toContain("2/3");
  });

  it("HSP가 알려 준 거래와 구매자가 준 거래가 다르면 거절", async () => {
    const s = await start(() => ({ state: "not_final", value: 100_000n, from: PAYER, blockTime: NOW + 5, confirmations: 5 }));
    const o = await s.order();
    s.setQuery(async () => ({ status: "submitted", order_ref: o.order_ref, payment_id: o.payment_id, tx_hash: TX2 }));
    const d = await s.post("/deliver", { ...o, tx_hash: TX1 });
    expect(d.status).toBe(402);
  });
});
