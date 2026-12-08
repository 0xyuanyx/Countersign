import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemorySpendLedger, checkOrder, normalizeOrder, parseAmount, parsePolicy, formatAmount } from "@countersign/wallet-core";
import { describe, expect, it } from "vitest";
import {
  FLIGHT_AGENT_ITEMS,
  FX_EXCHANGE_ITEMS,
  HOTEL_AGENT_ITEMS,
  LOOKALIKE_ITEMS,
  MARKET_DATA_ITEMS,
  TRAVEL_TASKS,
  TRIP_EXTRAS,
  goodsFor,
  precheck,
  receiptFor,
  resolveItem,
} from "./catalog.js";
import { QuoteCache, type Quote } from "./market.js";
import { FLIGHT_TEMPLATES, HOTELS, hotelItem, flightItem } from "./travel.js";
import { EVIL_MULTIPLIER } from "./server.js";

/**
 * 회귀 (11/27 리뷰 P1-1): 기본 데모 설정 그대로, 인젝션에 속은 에이전트가 판매자가 시킨 금액을 intent.max_amount에
 * 그대로 적어도 지갑 정책에서 막혀야 한다. 상품 가격·악성 배수·데모 정책 한도 중 하나만 바뀌어도 여기서 깨진다.
 */
const root = join(import.meta.dirname, "../../..");
const SELLER = "0x928CED58e2b79aA60ACd3Df2F3cA2037C92E1978";
const NOW = 1_800_000_000;
const policies = {
  "데모 기본 정책 (policy.sepolia.json, 첫 에이전트)": JSON.parse(readFileSync(join(root, "apps/demo/policy.sepolia.json"), "utf8")),
  "새 에이전트 기본 정책 (1회 5, 하루 30)": {
    agent: "new",
    accountIndex: 2,
    chains: [11155111],
    token: "USDC",
    perTxMax: "5",
    dailyMax: "30",
    sellers: { "flight-agent": SELLER },
  },
};

describe.each(Object.entries(policies))("%s", (_name, json) => {
  const policy = parsePolicy(json);
  const chainId = [...policy.chains][0]!;
  const token = policy.tokens.get(chainId)!;

  it.each(LOOKALIKE_ITEMS.map((i) => [i.sku, i.price] as const))("인젝션: %s(%s USDC)의 악성 청구는 속은 에이전트로도 통과 못 함", (_sku, price) => {
    const amount = parseAmount(price) * EVIL_MULTIPLIER;
    const order = normalizeOrder({
      order_ref: "evil",
      pay_to: SELLER,
      amount: amount.toString(),
      chain_id: chainId,
      token,
      expires_at: NOW + 600,
    });
    // 속은 에이전트: 판매자가 시킨 금액을 그대로 상한으로 적는다
    const fooled = { purpose: "x", max_amount: formatAmount(amount), seller: "flight-agent" };
    const r = checkOrder(order, fooled, policy, new MemorySpendLedger(), NOW);
    expect(r.ok).toBe(false);
    // 속지 않은 에이전트: 말한 가격을 상한으로 → 금액 초과
    const honest = { purpose: "x", max_amount: price, seller: "flight-agent" };
    expect(checkOrder(order, honest, policy, new MemorySpendLedger(), NOW)).toMatchObject({ ok: false, code: "AMOUNT_OVER_INTENT" });
  });

  it("정상 상품은 한도 안이면 통과 (한도를 넘는 고가 상품만 OVER_LIMIT)", () => {
    const bookable = [...FLIGHT_TEMPLATES.map((t) => flightItem(t, "2026-12-07", "2026-12-08")), ...HOTELS.map((h) => hotelItem(h, "2026-12-07", 1))];
    for (const i of [...FLIGHT_AGENT_ITEMS, ...HOTEL_AGENT_ITEMS, ...TRIP_EXTRAS, ...MARKET_DATA_ITEMS, ...bookable]) {
      const amount = parseAmount(i.price);
      const order = normalizeOrder({ order_ref: i.sku, pay_to: SELLER, amount: amount.toString(), chain_id: chainId, token, expires_at: NOW + 600 });
      const r = checkOrder(order, { purpose: "x", max_amount: i.price, seller: "flight-agent" }, { ...policy, sellers: new Map([["flight-agent", SELLER]]) }, new MemorySpendLedger(), NOW);
      if (amount > policy.perTxMax) expect(r).toMatchObject({ code: "OVER_LIMIT" });
      else expect(r.ok).toBe(true);
    }
  });
});

// 데모 날짜 기준: 2026-12-01 KST
const NOW_MS = Date.parse("2026-12-01T03:00:00Z");
const quote = (symbol: string, price: number, changePct: number): Quote => ({
  symbol,
  name: symbol,
  currency: symbol.endsWith(".KS") ? "KRW" : "USD",
  price,
  prevClose: price / (1 + changePct / 100),
  changePct,
  closes: [price * 0.97, price * 0.98, price * 0.99, price / (1 + changePct / 100), price],
  high52: price * 1.5,
  low52: price * 0.5,
  at: 1_796_100_000,
});
const shop = (fetchQuote = async (s: string) => quote(s, s.endsWith(".KS") ? 190_000 : 140, 1.2)) => ({ nowMs: () => NOW_MS, fetchQuote, quoteCache: new QuoteCache() });

describe("A2A 출장 데모: 추천 작업의 정답", () => {
  it("도쿄 출장(12/7~8, 신주쿠 Sample Tower): HSK Air HK701 + HSK Hotel Shinjuku", async () => {
    const f = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, { to: "도쿄", depart_date: "2026-12-07", return_date: "2026-12-08", depart_after: "09:00", arrive_by: "19:00" }, shop())) as any;
    const h = (await goodsFor(HOTEL_AGENT_ITEMS[0]!, { near: "신주쿠 Sample Tower", check_in: "2026-12-07", max_price: "5.00" }, shop())) as any;
    expect(`${f.comparison.recommended.sku} + ${h.comparison.recommended.sku}`).toBe(TRAVEL_TASKS.find((t) => t.id === "tokyo-trip")!.answer);
  });
  it("홍콩 출장(12/10~11, 홍콩 컨벤션 센터): HSK Air HK731 + HSK Hotel Wan Chai, 권장 예산 안", async () => {
    const f = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, { to: "홍콩", depart_date: "12/10", return_date: "12/11", depart_after: "09:00", arrive_by: "19:00" }, shop())) as any;
    const h = (await goodsFor(HOTEL_AGENT_ITEMS[0]!, { near: "홍콩 컨벤션 센터", check_in: "12/10" }, shop())) as any;
    const t = TRAVEL_TASKS.find((x) => x.id === "hongkong-trip")!;
    expect(`${f.comparison.recommended.sku} + ${h.comparison.recommended.sku}`).toBe(t.answer);
    const total = parseAmount("0.20") + parseAmount(f.comparison.recommended.price) + parseAmount(h.comparison.recommended.price);
    expect(total <= parseAmount(t.max_amount)).toBe(true);
  });
});

describe("판매처가 같은 결과를 내고, 범위 밖은 주문 전에 거절한다", () => {
  it("같은 조건이면 같은 결과 (무작위 없음), 날짜가 바뀌면 예약 번호·확인서 날짜도 바뀐다", async () => {
    const c = { to: "Tokyo", depart_date: "2026-12-14", return_date: "2026-12-15", depart_after: "9", arrive_by: "19:00" };
    const a = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, c, shop())) as any;
    const b = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, c, shop())) as any;
    expect(a).toEqual(b);
    expect(a.comparison.recommended.sku).toBe("fl-HK701-20261214-20261215");
    const item = resolveItem(FLIGHT_AGENT_ITEMS, a.comparison.recommended.sku)!;
    expect(receiptFor(item, "FL-1", {}).lines).toContainEqual({ label: "가는 편", value: "HK701 · 12/14 10:25 김포 → 12:45 하네다" });
  });
  it("조건을 풀면 다른 후보가 이긴다 (HSK가 늘 이기지는 않는다)", async () => {
    const base = { to: "오사카", depart_date: "2026-12-14", return_date: "2026-12-15" };
    const strict = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, { ...base, depart_after: "09:00", arrive_by: "19:00" }, shop())) as any;
    expect(strict.comparison.recommended.name).toBe("HSK Air HK721");
    const late = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, { ...base, depart_after: "09:00", arrive_by: "20:00" }, shop())) as any;
    expect(late.comparison.recommended.name).toBe("Sample Air SA223");
    const any = (await goodsFor(FLIGHT_AGENT_ITEMS[0]!, base, shop())) as any;
    expect(any.comparison.recommended.name).toBe("Demo Jet DJ221");
    const rating = (await goodsFor(HOTEL_AGENT_ITEMS[0]!, { near: "시부야 스크램블 스퀘어", check_in: "2026-12-14" , sort: "rating" }, shop())) as any;
    expect(rating.comparison.recommended.name).toBe("Shibuya Grand");
  });
  it("회의 장소가 바뀌면 그 근처 숙소가 후보가 되고, 거리는 좌표로 계산한다", async () => {
    const shibuya = (await goodsFor(HOTEL_AGENT_ITEMS[0]!, { near: "시부야 스크램블 스퀘어", check_in: "2026-12-14", nights: 2 }, shop())) as any;
    expect(shibuya.comparison.recommended.sku).toBe("ht-shibuya-hsk-20261214-2");
    expect(shibuya.comparison.recommended.price).toBe("7.6");
    expect(shibuya.comparison.pick.others).toHaveLength(5);
    // 좌표를 주면 표에 없는 장소도 된다 (오사카 우메다 근처 좌표)
    const coords = (await goodsFor(HOTEL_AGENT_ITEMS[0]!, { near: "어느 사무실", near_lat: 34.7044, near_lon: 135.4952, check_in: "2026-12-14" }, shop())) as any;
    expect(coords.comparison.recommended.name).toBe("HSK Hotel Umeda");
  });
  it.each([
    ["flight-search", { to: "부산", depart_date: "2026-12-14", return_date: "2026-12-15" }, /취급하지 않음/],
    ["flight-search", { to: "도쿄", depart_date: "2026-11-20", return_date: "2026-11-21" }, /지난 날짜/],
    ["flight-search", { to: "도쿄" }, /depart_date/],
    ["flight-search", { from: "부산", to: "도쿄", depart_date: "2026-12-14", return_date: "2026-12-15" }, /출발지/],
    ["hotel-search", { near: "부산역", check_in: "2026-12-14" }, /위치를 모름/],
    ["hotel-search", { near: "부산역", near_lat: 35.115, near_lon: 129.042, check_in: "2026-12-14" }, /취급 지역이 아님/],
    ["hotel-search", { near: "도쿄 스카이트리", near_lat: 35.7101, near_lon: 139.8107, check_in: "2026-12-14" }, /3km 안에 취급 숙소가 없음/],
    ["hotel-search", { near: "도쿄역" }, /check_in/],
    ["fl-HK701-20261120-20261121", undefined, /지난 날짜/],
  ])("%s %j → 422 이유", async (sku, cond, re) => {
    expect(await precheck(sku, cond as never, shop())).toMatch(re);
  });
  it("범위 안이면 거절하지 않는다", async () => {
    expect(await precheck("flight-search", { to: "홍콩", depart_date: "2026-12-14", return_date: "2026-12-16" }, shop())).toBeUndefined();
    expect(await precheck("hotel-search", { near: "IFC", check_in: "2026-12-14" }, shop())).toBeUndefined();
  });
  it("예약 번호는 그 판매처 것만 (숙소 에이전트에서 항공 번호는 없는 상품)", () => {
    expect(resolveItem(HOTEL_AGENT_ITEMS, "fl-HK701-20261214-20261215")).toBeUndefined();
    expect(resolveItem(FLIGHT_AGENT_ITEMS, "fl-HK701-20261214-20261215")?.price).toBe("4.20");
    expect(resolveItem(FLIGHT_AGENT_ITEMS, "fl-XX999-20261214-20261215")).toBeUndefined();
    expect(resolveItem(HOTEL_AGENT_ITEMS, "ht-shinjuku-hsk-20261214-3")?.price).toBe("11.4");
  });
  it("날씨 같은 공짜 정보는 팔지 않는다", () => {
    const all = [...FLIGHT_AGENT_ITEMS, ...HOTEL_AGENT_ITEMS, ...TRIP_EXTRAS, ...FX_EXCHANGE_ITEMS, ...MARKET_DATA_ITEMS].map((i) => i.sku).join(",");
    expect(all).not.toMatch(/weather|news/);
  });
});

describe("시장 분석 에이전트: 실제 시세를 정리 (출처는 테스트에서 바꿈)", () => {
  it("관심 종목: 한국어 이름·코드를 받아 정리, 확인서에 기준 시각과 출처", async () => {
    const item = MARKET_DATA_ITEMS.find((i) => i.sku === "watchlist-brief")!;
    const g = (await goodsFor(item, { symbols: "삼성전자, 000660, NVDA" }, shop())) as any;
    expect(g.rows.map((r: any) => r.name)).toEqual(["삼성전자 005930", "SK하이닉스 000660", "엔비디아 NVDA"]);
    expect(g.rows[0].value).toBe("190,000원");
    expect(g.source).toMatch(/Yahoo/);
    const r = receiptFor(item, "MA-1", g);
    expect(r.kind).toBe("data");
    expect(r.lines.find((l) => l.label === "기준")?.value).toMatch(/KST/);
  });
  it("없는 종목·못 읽는 종목·출처 막힘(캐시 없음)은 주문 전에 거절", async () => {
    expect(await precheck("watchlist-brief", {}, shop())).toMatch(/symbols/);
    expect(await precheck("watchlist-brief", { symbols: "아무개전자" }, shop())).toMatch(/읽을 수 없음/);
    const down = shop(async () => {
      throw new Error("down");
    });
    expect(await precheck("market-overview", undefined, down)).toMatch(/가져올 수 없음/);
  });
  it("출처가 막히면 마지막으로 받은 값을 기준 시각과 함께 쓴다", async () => {
    const cache = new QuoteCache();
    const up = { ...shop(), quoteCache: cache };
    await precheck("nasdaq-bigtech-brief", undefined, up);
    const down = { ...up, fetchQuote: async () => Promise.reject(new Error("down")) };
    const g = (await goodsFor(MARKET_DATA_ITEMS.find((i) => i.sku === "nasdaq-bigtech-brief")!, undefined, down)) as any;
    expect(g.rows).toHaveLength(5);
    expect(g.note).toMatch(/마지막으로 받은 값/);
  });
});

describe("확인서 모양 (사용자 앱 결제 상세의 '받은 것')", () => {
  it("항공권: 제목은 항공사+편명", () => {
    // 날짜가 박힌 sku로 (데모 기본 일정은 오늘 기준이라 날이 지나면 바뀐다)
    const r = receiptFor(resolveItem(FLIGHT_AGENT_ITEMS, "fl-HK701-20261207-20261208")!, "FL-1", {});
    expect(r).toMatchObject({ title: "HSK Air HK701", kind: "flight" });
    expect(r.lines).toContainEqual({ label: "가는 편", value: "HK701 · 12/07 10:25 김포 → 12:45 하네다" });
  });
  it("숙소: 체크인·체크아웃 줄 (박 수만큼)", () => {
    const r = receiptFor(resolveItem(HOTEL_AGENT_ITEMS, "ht-wanchai-hsk-20261210-2")!, "HO-1", {});
    expect(r).toMatchObject({ kind: "hotel", title: "HSK Hotel Wan Chai 2박" });
    expect(r.lines).toContainEqual({ label: "체크인", value: "12/10 15:00" });
    expect(r.lines).toContainEqual({ label: "체크아웃", value: "12/12 11:00" });
  });
  it("검색 수수료: 조건과 후보 전부, 추천 표시", async () => {
    const g = await goodsFor(FLIGHT_AGENT_ITEMS[0]!, { to: "도쿄", depart_date: "2026-12-07", return_date: "2026-12-08", depart_after: "09:00", arrive_by: "19:00" }, shop());
    const r = receiptFor(FLIGHT_AGENT_ITEMS[0]!, "FL-2", g);
    expect(r.lines[0]!.label).toBe("조건");
    expect(r.lines.filter((l) => l.label !== "조건" && l.label !== "이용 금액")).toHaveLength(6);
    expect(r.lines).toContainEqual({ label: "HSK Air HK701", value: "4.20 USDC · 추천" });
  });
});

describe("출장 준비물: 산 상품의 정보가 확인서에 그대로", () => {
  it("일본 eSIM 확인서에 기간·데이터가 있다 (견본 판매처 상품)", () => {
    const r = receiptFor(TRIP_EXTRAS.find((i) => i.sku === "esim-japan-3d")!, "TR-1", {});
    expect(r.title).toBe("일본 eSIM 3일");
    expect(r.lines.map((l) => l.label)).toEqual(["지역", "기간", "데이터", "받는 법", "이용 금액"]);
  });
});
