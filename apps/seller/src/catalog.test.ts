import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemorySpendLedger, checkOrder, normalizeOrder, parseAmount, parsePolicy, formatAmount } from "@countersign/wallet-core";
import { describe, expect, it } from "vitest";
import {
  receiptFor,
  FLIGHT_AGENT_ITEMS,
  FX_EXCHANGE_ITEMS,
  HOTEL_AGENT_ITEMS,
  LOOKALIKE_ITEMS,
  TRAVEL_TASKS,
  TRIP_EXTRAS,
  compareFlights,
  compareHotels,
  goodsFor,
} from "./catalog.js";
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
  "새 에이전트 기본 정책 (1회 0.5, 하루 5)": {
    agent: "new",
    accountIndex: 2,
    chains: [11155111],
    token: "USDC",
    perTxMax: "0.5",
    dailyMax: "5",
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
    for (const i of [...FLIGHT_AGENT_ITEMS, ...HOTEL_AGENT_ITEMS, ...TRIP_EXTRAS]) {
      const amount = parseAmount(i.price);
      const order = normalizeOrder({ order_ref: i.sku, pay_to: SELLER, amount: amount.toString(), chain_id: chainId, token, expires_at: NOW + 600 });
      const r = checkOrder(order, { purpose: "x", max_amount: i.price, seller: "flight-agent" }, { ...policy, sellers: new Map([["flight-agent", SELLER]]) }, new MemorySpendLedger(), NOW);
      if (amount > policy.perTxMax) expect(r).toMatchObject({ code: "OVER_LIMIT" });
      else expect(r.ok).toBe(true);
    }
  });
});

describe("A2A 출장 데모: 항공권·숙소 에이전트의 비교", () => {
  const trip = { depart_after: "09:00", arrive_by: "19:00", max_price: "0.50" };

  it("출장 조건이면 HSK Air가 고른 편, 나머지 5편은 모두 정보와 탈락 이유가 채워진다", () => {
    const c = compareFlights(trip);
    expect(c.recommended?.sku).toBe("flight-hk701");
    expect(c.pick).toMatchObject({ kind: "flight", total: 6, chosen: { name: "HSK Air HK701" } });
    expect(c.pick!.others).toHaveLength(5);
    for (const o of c.pick!.others) {
      expect(o.facts.length).toBeGreaterThanOrEqual(3);
      expect(o.reason).toBeTruthy();
      expect(o.detail).toBeTruthy();
    }
  });
  it("수하물이 꼭 필요하든 아니든, 예산이 없어도 시간 조건이면 HSK Air가 가장 싸다 (가성비)", () => {
    expect(compareFlights({ ...trip, need_checked_bag: true }).recommended?.sku).toBe("flight-hk701");
    expect(compareFlights({ depart_after: "09:00", arrive_by: "19:00" }).recommended?.sku).toBe("flight-hk701");
  });
  it("회의 장소 근처면 HSK Hotel이 가장 가깝고(기본), 평점 순이어도 예산 안에서는 HSK Hotel", () => {
    const near = { near: "Shinjuku Sample Tower", max_price: "0.50" };
    const c = compareHotels(near);
    expect(c.recommended?.sku).toBe("hotel-hsk-shinjuku");
    expect(c.pick!.others).toHaveLength(5);
    expect(c.pick!.chosen.facts.find((f) => f.label === "회의 장소까지")?.value).toBe("150m");
    for (const o of c.pick!.others) expect(o.facts.length).toBeGreaterThanOrEqual(3);
    expect(compareHotels({ ...near, sort: "rating" }).recommended?.sku).toBe("hotel-hsk-shinjuku");
  });
  it("조건 형식이 조금 달라도 같은 결과 ('9:00', 문자열 불·숫자)", () => {
    expect(compareFlights({ depart_after: "9:00", arrive_by: "19", need_checked_bag: "false" } as never).recommended?.sku).toBe("flight-hk701");
    expect(compareHotels({ near: "Shinjuku Sample Tower", max_price: 0.5, max_distance_m: "1000" } as never).recommended?.sku).toBe("hotel-hsk-shinjuku");
  });
  it("조건을 바꾸면 결과도 바뀐다 (고정 답이 아니다)", () => {
    expect(compareHotels({ max_distance_m: 10_000, sort: "price" }).recommended?.sku).toBe("hotel-ikebukuro-budget");
    expect(compareFlights({}).recommended?.sku).toBe("flight-dj201");
  });
  it("검색 상품 납품물은 비교 결과, 추천 칩 정답과 맞는다", () => {
    const g = goodsFor("flight-search", trip) as { comparison: ReturnType<typeof compareFlights> };
    expect(g.comparison.recommended?.sku).toBe("flight-hk701");
    expect(TRAVEL_TASKS.find((t) => t.id === "tokyo-trip")!.answer).toBe("flight-hk701 + hotel-hsk-shinjuku");
  });
  it("날씨·주가 같은 공짜 정보는 팔지 않는다", () => {
    const all = [...FLIGHT_AGENT_ITEMS, ...HOTEL_AGENT_ITEMS, ...TRIP_EXTRAS, ...FX_EXCHANGE_ITEMS].map((i) => i.sku).join(",");
    expect(all).not.toMatch(/weather|stock|fx-usdjpy|news/);
  });
});

describe("확인서 모양 (주인 앱 결제 상세의 '받은 것')", () => {
  it("항공권: 제목은 항공사+편명, 가는 편은 'HK701 · 12/07 10:25 김포 → 12:45 하네다'", () => {
    const r = receiptFor("flight-hk701", "FL-1");
    expect(r).toMatchObject({ title: "HSK Air HK701", kind: "flight" });
    expect(r.lines).toContainEqual({ label: "가는 편", value: "HK701 · 12/07 10:25 김포 → 12:45 하네다" });
  });
  it("숙소: 체크인·체크아웃 줄", () => {
    const r = receiptFor("hotel-hsk-shinjuku", "HO-1");
    expect(r.kind).toBe("hotel");
    expect(r.lines.map((l) => l.label)).toEqual(expect.arrayContaining(["체크인", "체크아웃"]));
  });
  it("검색 수수료: 조건과 후보 전부, 추천 표시", () => {
    const r = receiptFor("flight-search", "FL-2", { depart_after: "09:00", arrive_by: "19:00" });
    expect(r.lines[0]!.label).toBe("조건");
    expect(r.lines.filter((l) => l.label !== "조건" && l.label !== "이용 금액")).toHaveLength(6);
    expect(r.lines).toContainEqual({ label: "HSK Air HK701", value: "0.42 USDC · 추천" });
    expect(r.lines.length).toBeLessThanOrEqual(20);
  });
});
