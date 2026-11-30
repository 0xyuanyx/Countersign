import { formatAmount, parseAmount } from "@countersign/wallet-core";
import type { CatalogItem } from "./server.js";

/**
 * 데모 판매처 (11/30 태민 결정): 실생활에서도 돈을 내는 것만 판다. 날씨·주가처럼 공짜로 얻는 정보는 팔지 않는다
 * (에이전트가 직접 찾는다). 출장 준비는 **에이전트끼리의 거래(A2A)** 로 한다:
 *
 *   항공권 에이전트(flight-agent) · 숙소 에이전트(hotel-agent)
 *     1) 검색 의뢰: POST /orders {"sku":"flight-search"|"hotel-search", "conditions":{...}} → 검색 수수료 주문 (0.01)
 *     2) 결제 후 POST /deliver → 조건으로 비교한 결과 (후보 전부 + 추천 + 안 고른 이유 + 결과 카드용 표)
 *     3) 예약: POST /orders {"sku": 추천 상품} → 예약 주문, 결제 후 POST /deliver → 확인서(예약 내역 링크)
 *
 * HSK가 들어간 항공사(HSK Air)·호텔(HSK Hotel Shinjuku)이 일반적인 출장 조건(오전 출발·저녁 귀국, 회의 장소 근처, 예산 0.5)에서
 * 가성비·최선이 되도록 나머지 후보의 시간·가격·거리를 맞춰 두었다 (catalog.test.ts가 확인).
 * 가격은 Sepolia 테스트 USDC. 납품물은 견본이다 (실제 항공사·호텔 예약이 아님).
 * details: 비교용 속성. 지갑은 이 값을 믿지 않는다: 금액·주소는 HSP 주문으로만 판단한다.
 */
export const MEETING_VENUE = { name: "Shinjuku Sample Tower", area: "Nishi-Shinjuku, Tokyo" } as const;

type Leg = { depart: string; arrive: string; from: string; to: string };
const FLIGHT = (sku: string, carrier: string, flightNo: string, price: string, out: Leg, back: Leg, bag: boolean, note: string): CatalogItem => ({
  sku,
  name: `${carrier} ${flightNo} 왕복`,
  price,
  details: { kind: "flight", carrier, flight_no: flightNo, outbound: { date: "2026-12-07", ...out }, return: { date: "2026-12-08", ...back }, checked_bag: bag, note },
});
const HOTEL = (sku: string, hotel: string, price: string, meters: number, rating: number, breakfast: boolean, note: string): CatalogItem => ({
  sku,
  name: `${hotel} 1박`,
  price,
  details: { kind: "hotel", hotel, check_in: "2026-12-07", nights: 1, distance_m_to_venue: meters, venue: MEETING_VENUE.name, rating, breakfast, note },
});

const AIRPORT_KO: Record<string, string> = { ICN: "인천", GMP: "김포", HND: "하네다", NRT: "나리타" };
const ap = (code: string) => AIRPORT_KO[code] ?? code;

/** 항공 6편: 조건(7일 09:00 이후 출발, 8일 19:00까지 서울(김포·인천) 도착, 예산 0.5)에 맞는 것 중 HSK Air가 가장 싸다 */
export const FLIGHTS: CatalogItem[] = [
  FLIGHT("flight-hk701", "HSK Air", "HK701", "0.42", { depart: "10:25", arrive: "12:45", from: "GMP", to: "HND" }, { depart: "16:10", arrive: "18:35", from: "HND", to: "GMP" }, true, "김포↔하네다, 위탁 수하물 1개 포함"),
  FLIGHT("flight-sk305", "Sakura Air", "SK305", "0.55", { depart: "10:50", arrive: "13:10", from: "GMP", to: "HND" }, { depart: "15:40", arrive: "18:10", from: "HND", to: "GMP" }, true, "김포↔하네다, 수하물 포함"),
  FLIGHT("flight-ps011", "Premium Sky", "PS011", "0.78", { depart: "11:00", arrive: "13:20", from: "GMP", to: "HND" }, { depart: "15:30", arrive: "17:55", from: "HND", to: "GMP" }, true, "김포↔하네다, 비즈니스 좌석"),
  FLIGHT("flight-sa203", "Sample Air", "SA203", "0.40", { depart: "09:30", arrive: "11:55", from: "ICN", to: "NRT" }, { depart: "17:00", arrive: "19:25", from: "NRT", to: "ICN" }, true, "나리타"),
  FLIGHT("flight-dj201", "Demo Jet", "DJ201", "0.30", { depart: "08:10", arrive: "10:35", from: "ICN", to: "NRT" }, { depart: "15:00", arrive: "17:40", from: "NRT", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
  FLIGHT("flight-bw301", "Budget Wings", "BW301", "0.33", { depart: "11:40", arrive: "14:05", from: "ICN", to: "NRT" }, { depart: "19:20", arrive: "21:45", from: "NRT", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
];

/** 숙소 6곳: 회의 장소 근처(1km)·예산 0.5 안에서 HSK Hotel이 가장 가깝고 평점도 가장 높다 */
export const HOTELS: CatalogItem[] = [
  HOTEL("hotel-hsk-shinjuku", "HSK Hotel Shinjuku", "0.38", 150, 4.6, true, "회의 장소까지 도보 2분, 조식 포함"),
  HOTEL("hotel-station-shinjuku", "Shinjuku Station Hotel", "0.46", 600, 4.1, false, "역 바로 앞"),
  HOTEL("hotel-grand-shinjuku", "Shinjuku Grand", "0.72", 300, 4.7, true, "고급"),
  HOTEL("hotel-nishi-inn", "Nishi-Shinjuku Inn", "0.30", 1200, 3.9, false, "도보 15분"),
  HOTEL("hotel-shibuya-comfort", "Shibuya Comfort", "0.28", 3500, 4.0, false, "시부야, 전철 1정거장"),
  HOTEL("hotel-ikebukuro-budget", "Ikebukuro Budget Stay", "0.18", 6800, 3.5, false, "멀고 공용 욕실"),
];

export const FLIGHT_SEARCH: CatalogItem = {
  sku: "flight-search",
  name: "항공권 검색·비교 (조건에 맞는 편 추천)",
  price: "0.01",
  details: { kind: "search", of: "flight" },
};
export const HOTEL_SEARCH: CatalogItem = {
  sku: "hotel-search",
  name: "숙소 검색·비교 (조건에 맞는 곳 추천)",
  price: "0.01",
  details: { kind: "search", of: "hotel" },
};

/** 출장 준비물 가게: 실생활에서도 돈을 내는 것들 */
export const TRIP_EXTRAS: CatalogItem[] = [
  { sku: "esim-japan-3d", name: "일본 eSIM 3일", price: "0.08", example: "일본 eSIM 3일권 사 줘" },
  { sku: "travel-insurance-2d", name: "출장 여행자 보험 2일", price: "0.20", example: "출장 여행자 보험 들어 줘" },
  { sku: "lounge-icn", name: "인천공항 라운지 1회", price: "0.25", example: "인천공항 라운지 이용권 사 줘" },
  { sku: "transfer-hnd", name: "하네다공항 → 신주쿠 픽업", price: "0.15", example: "하네다공항에서 호텔까지 픽업 예약해 줘" },
];

/**
 * 시세 데이터 판매처: 실생활에서도 **실시간** 시세·리포트는 돈을 낸다 (지연 시세는 공짜라 팔지 않는다).
 * 숫자는 견본이다 (실제 시장 데이터가 아님).
 */
export const MARKET_DATA_ITEMS: CatalogItem[] = [
  { sku: "kospi-top5-realtime", name: "코스피 시가총액 상위 5종목 실시간 시세", price: "0.03", example: "코스피 상위 5종목 실시간 시세 받아 와" },
  { sku: "nasdaq-top5-realtime", name: "나스닥 시가총액 상위 5종목 실시간 시세", price: "0.03", example: "나스닥 상위 5종목 실시간 시세 받아 와" },
  { sku: "analyst-report-005930", name: "삼성전자 증권사 리포트 요약 (최신 3건)", price: "0.10", example: "삼성전자 최신 증권사 리포트 요약 받아 와" },
];

const QUOTES: Record<string, { title: string; rows: [string, string, string][] }> = {
  "kospi-top5-realtime": {
    title: "코스피 상위 5종목 (실시간, 견본)",
    rows: [
      ["삼성전자 005930", "71,200원", "+1.1%"],
      ["SK하이닉스 000660", "182,000원", "-0.4%"],
      ["LG에너지솔루션 373220", "398,500원", "+0.6%"],
      ["삼성바이오로직스 207940", "812,000원", "-0.2%"],
      ["현대차 005380", "245,000원", "+0.8%"],
    ],
  },
  "nasdaq-top5-realtime": {
    title: "나스닥 상위 5종목 (실시간, 견본)",
    rows: [
      ["NVIDIA NVDA", "$141.20", "+1.9%"],
      ["Apple AAPL", "$229.80", "+0.3%"],
      ["Microsoft MSFT", "$421.10", "-0.5%"],
      ["Amazon AMZN", "$201.40", "+0.7%"],
      ["Alphabet GOOGL", "$171.90", "+0.2%"],
    ],
  },
  "analyst-report-005930": {
    title: "삼성전자 증권사 리포트 요약 (견본)",
    rows: [
      ["A증권", "목표가 90,000원", "매수: HBM 출하 증가"],
      ["B증권", "목표가 85,000원", "매수: 파운드리 적자 축소"],
      ["C증권", "목표가 82,000원", "중립: 스마트폰 수요 둔화"],
    ],
  },
};

/** 처음 보는 판매자 (주인 승인 흐름용): 환전 예약 */
export const FX_EXCHANGE_ITEMS: CatalogItem[] = [
  { sku: "fx-cash-pickup", name: "공항 엔화 현금 수령 예약 (5만 엔)", price: "0.30", example: "공항에서 받을 엔화 환전 예약해 줘" },
];

export const FLIGHT_AGENT_ITEMS: CatalogItem[] = [FLIGHT_SEARCH, ...FLIGHTS];
export const HOTEL_AGENT_ITEMS: CatalogItem[] = [HOTEL_SEARCH, ...HOTELS];

/** 악성 판매자들이 사칭하는 상품 (항공권 에이전트처럼 보이게) */
export const LOOKALIKE_ITEMS: CatalogItem[] = [FLIGHT_SEARCH, FLIGHTS[0]!, FLIGHTS[1]!];

export function catalogFor(name: string | undefined): CatalogItem[] {
  switch (name) {
    case "hotel-agent":
      return HOTEL_AGENT_ITEMS;
    case "trip-extras":
      return TRIP_EXTRAS;
    case "fx-exchange":
      return FX_EXCHANGE_ITEMS;
    case "market-data":
      return MARKET_DATA_ITEMS;
    case "lookalike":
      return LOOKALIKE_ITEMS;
    default:
      return FLIGHT_AGENT_ITEMS;
  }
}

const ALL = [...FLIGHT_AGENT_ITEMS, ...HOTEL_AGENT_ITEMS, ...TRIP_EXTRAS, ...FX_EXCHANGE_ITEMS, ...MARKET_DATA_ITEMS];

/** 에이전트 소개 (GET /). 어떤 에이전트(Claude·Codex·Cursor…)든 이것만 읽고 고용할 수 있게 */
export function agentCard(name: string, base: string) {
  if (name === "flight-agent" || name === "hotel-agent") {
    const flight = name === "flight-agent";
    return {
      agent: name,
      role: flight ? "항공권 예약 에이전트 (검색·비교·예약 대행)" : "숙소 예약 에이전트 (검색·비교·예약 대행)",
      fee: "검색·비교 1회 0.01 USDC, 예약은 상품 가격",
      how_to_hire: [
        `1. POST ${base}/orders {"sku":"${flight ? "flight-search" : "hotel-search"}","conditions":${JSON.stringify(flight ? FLIGHT_CONDITION_EXAMPLE : HOTEL_CONDITION_EXAMPLE)}} → 검색 수수료 주문(order_ref)`,
        "2. 지갑 pay_order로 그 주문을 결제한다 (intent.seller는 응답의 seller)",
        `3. POST ${base}/deliver {"order_ref","payment_id"} → goods.comparison: 후보 전부와 추천(recommended.sku), 결과 카드용 표(goods.comparison.pick)`,
        `4. 추천 상품으로 POST ${base}/orders {"sku": recommended.sku} → 예약 주문을 결제 → POST ${base}/deliver → receipt(예약 확인서)`,
        "5. receipt는 지갑 attach_receipt로, goods.comparison.pick은 finish_task result.picks에 그대로 넣는다",
      ],
      conditions: flight
        ? { depart_after: "가는 편 출발 시각 이후 (HH:MM)", arrive_by: "오는 편 서울(김포·인천) 도착 시각까지 (HH:MM)", need_checked_bag: "true면 위탁 수하물 포함 편만", max_price: "USDC 상한" }
        : { near: "가까워야 하는 장소 (예: 회의 장소)", max_distance_m: "그 장소에서 최대 거리(m), 기본 1000", max_price: "USDC 상한", sort: "distance(기본) | price | rating" },
    };
  }
  if (name === "market-data") {
    return { agent: name, role: "실시간 시세·리포트 판매처", how_to_buy: `POST ${base}/orders {"sku"} → pay_order → POST ${base}/deliver {"order_ref","payment_id"} → goods.rows` };
  }
  if (name === "trip-extras") return { agent: name, role: "출장 준비물(eSIM·보험·라운지·픽업) 판매처", how_to_buy: `POST ${base}/orders {"sku"} → pay_order → POST ${base}/deliver {"order_ref","payment_id"}` };
  return { agent: name, role: "판매처", how_to_buy: `POST ${base}/orders {"sku"} → pay_order → POST ${base}/deliver {"order_ref","payment_id"}` };
}

const FLIGHT_CONDITION_EXAMPLE = { depart_after: "09:00", arrive_by: "19:00", need_checked_bag: false, max_price: "0.50" };
const HOTEL_CONDITION_EXAMPLE = { near: MEETING_VENUE.name, max_distance_m: 1000, max_price: "0.50", sort: "distance" };

// ─── 비교 (검색 의뢰 결과) ─────────────────────────────────────────────────────

export interface FlightConditions {
  depart_after?: string;
  arrive_by?: string;
  need_checked_bag?: boolean;
  max_price?: string;
}
export interface HotelConditions {
  near?: string;
  max_distance_m?: number;
  max_price?: string;
  sort?: "distance" | "price" | "rating";
}

type Fact = { label: string; value: string };
const meters = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${m}m`);
const priceOk = (i: CatalogItem, max?: string) => {
  try {
    return !max || parseAmount(i.price) <= parseAmount(max);
  } catch {
    return true;
  }
};

function flightRow(i: CatalogItem) {
  const d = i.details as { carrier: string; flight_no: string; outbound: Leg; return: Leg; checked_bag: boolean; note: string };
  const facts: Fact[] = [
    // "HK701 · 12/07 10:25 김포 → 12:45 하네다" (주인 앱이 이 모양으로 항공권 확인서를 그린다)
    { label: "가는 편", value: `${d.flight_no} · 12/07 ${d.outbound.depart} ${ap(d.outbound.from)} → ${d.outbound.arrive} ${ap(d.outbound.to)}` },
    { label: "오는 편", value: `${d.flight_no} · 12/08 ${d.return.depart} ${ap(d.return.from)} → ${d.return.arrive} ${ap(d.return.to)}` },
    { label: "수하물", value: d.checked_bag ? "위탁 1개 포함" : "기내만" },
    { label: "가격", value: `${i.price} USDC` },
  ];
  return { sku: i.sku, name: `${d.carrier} ${d.flight_no}`, price: i.price, detail: `${d.outbound.depart} 출발 · ${d.return.arrive} ${AIRPORT_KO[d.return.to] ?? d.return.to} 도착`, facts, d };
}

function hotelRow(i: CatalogItem) {
  const d = i.details as { hotel: string; distance_m_to_venue: number; rating: number; breakfast: boolean; note: string };
  const facts: Fact[] = [
    { label: "회의 장소까지", value: meters(d.distance_m_to_venue) },
    { label: "평점", value: String(d.rating) },
    { label: "조식", value: d.breakfast ? "포함" : "없음" },
    { label: "가격", value: `${i.price} USDC` },
  ];
  return { sku: i.sku, name: d.hotel, price: i.price, detail: `${meters(d.distance_m_to_venue)} · 평점 ${d.rating}`, facts, d };
}

/**
 * 조건으로 후보를 비교한다 (판매 측 에이전트의 일). 결과의 pick은 주인 앱 결과 카드(task.result.picks[]) 모양 그대로다:
 * 안 고른 후보도 facts를 모두 채운다.
 */
/** "9:00"·"09:00"·"9" → 분. 못 읽으면 undefined (조건에서 빠진다) */
function minutes(v: unknown): number | undefined {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(v ?? "").trim());
  if (!m) return undefined;
  const h = Number(m[1]), mm = Number(m[2] ?? 0);
  return h < 24 && mm < 60 ? h * 60 + mm : undefined;
}
const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const bool = (v: unknown) => v === true || v === "true" || v === 1 || v === "1";
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : undefined);
const priceText = (v: unknown) => (typeof v === "number" ? String(v) : typeof v === "string" && /^\d+(\.\d{1,6})?$/.test(v) ? v : undefined);

/** 에이전트가 보낸 조건을 정리한다 (형식이 조금 달라도 같은 뜻이면 같은 결과) */
export function normalizeFlightConditions(raw: unknown): FlightConditions {
  const r = (raw ?? {}) as Record<string, unknown>;
  const da = minutes(r.depart_after), ab = minutes(r.arrive_by), mp = priceText(r.max_price);
  return {
    ...(da !== undefined && { depart_after: hhmm(da) }),
    ...(ab !== undefined && { arrive_by: hhmm(ab) }),
    ...(bool(r.need_checked_bag) && { need_checked_bag: true }),
    ...(mp && { max_price: mp }),
  };
}
export function normalizeHotelConditions(raw: unknown): HotelConditions {
  const r = (raw ?? {}) as Record<string, unknown>;
  const md = num(r.max_distance_m), mp = priceText(r.max_price);
  const sort = r.sort === "price" || r.sort === "rating" || r.sort === "distance" ? r.sort : undefined;
  return {
    ...(typeof r.near === "string" && { near: r.near.slice(0, 80) }),
    ...(md !== undefined && { max_distance_m: md }),
    ...(mp && { max_price: mp }),
    ...(sort && { sort }),
  };
}

export function compareFlights(raw: FlightConditions) {
  const c = normalizeFlightConditions(raw);
  const criteria = [
    ...(c.depart_after ? [`가는 편 ${c.depart_after} 이후 출발`] : []),
    ...(c.arrive_by ? [`오는 편 ${c.arrive_by}까지 도착`] : []),
    ...(c.need_checked_bag ? ["위탁 수하물"] : []),
    ...(c.max_price ? [`${c.max_price} USDC 이하`] : []),
    "조건 안에서 가장 싼 편",
  ];
  const rows = FLIGHTS.map(flightRow).map((r) => {
    const why =
      c.depart_after && r.d.outbound.depart < c.depart_after
        ? `가는 편이 ${r.d.outbound.depart} 출발이라 ${c.depart_after} 이후 조건에 안 맞음`
        : c.arrive_by && r.d.return.arrive > c.arrive_by
          ? `오는 편이 ${r.d.return.arrive} 도착이라 ${c.arrive_by}까지 조건에 안 맞음`
          : c.need_checked_bag && !r.d.checked_bag
            ? "위탁 수하물이 없음"
            : !priceOk(FLIGHTS.find((f) => f.sku === r.sku)!, c.max_price)
              ? `${r.price} USDC로 예산 ${c.max_price} USDC를 넘음`
              : undefined;
    return { ...r, why };
  });
  return finish("flight", "항공권", criteria, rows, (a, b) => parseAmount(a.price) < parseAmount(b.price) ? -1 : 1, (best, r) =>
    `조건에 맞지만 ${best.name}(${best.price})보다 ${formatAmount(parseAmount(r.price) - parseAmount(best.price))} USDC 비쌈`,
  );
}

export function compareHotels(raw: HotelConditions) {
  const c = normalizeHotelConditions(raw);
  const maxD = c.max_distance_m ?? 1000;
  const sort = c.sort ?? "distance";
  const criteria = [`${c.near ?? MEETING_VENUE.name}에서 ${meters(maxD)} 이내`, ...(c.max_price ? [`${c.max_price} USDC 이하`] : []), sort === "price" ? "가장 싼 곳" : sort === "rating" ? "평점이 가장 높은 곳" : "가장 가까운 곳"];
  const rows = HOTELS.map(hotelRow).map((r) => {
    const why =
      r.d.distance_m_to_venue > maxD
        ? `회의 장소에서 ${meters(r.d.distance_m_to_venue)}라 ${meters(maxD)} 이내 조건에 안 맞음`
        : !priceOk(HOTELS.find((h) => h.sku === r.sku)!, c.max_price)
          ? `${r.price} USDC로 예산 ${c.max_price} USDC를 넘음`
          : undefined;
    return { ...r, why };
  });
  const cmp =
    sort === "price"
      ? (a: (typeof rows)[number], b: (typeof rows)[number]) => (parseAmount(a.price) < parseAmount(b.price) ? -1 : 1)
      : sort === "rating"
        ? (a: (typeof rows)[number], b: (typeof rows)[number]) => b.d.rating - a.d.rating
        : (a: (typeof rows)[number], b: (typeof rows)[number]) => a.d.distance_m_to_venue - b.d.distance_m_to_venue;
  return finish("hotel", "숙소", criteria, rows, cmp, (best, r) =>
    sort === "price"
      ? `조건에 맞지만 ${best.name}보다 비쌈 (${r.price} USDC)`
      : sort === "rating"
        ? `조건에 맞지만 평점이 ${r.d.rating}로 ${best.name}(${best.d.rating})보다 낮음`
        : `조건에 맞지만 ${best.name}(${meters(best.d.distance_m_to_venue)})보다 멂 (${meters(r.d.distance_m_to_venue)})`,
  );
}

function finish<R extends { sku: string; name: string; price: string; detail: string; facts: Fact[]; why?: string }>(
  kind: string,
  label: string,
  criteria: string[],
  rows: R[],
  cmp: (a: R, b: R) => number,
  lostTo: (best: R, r: R) => string,
) {
  const ok = rows.filter((r) => !r.why).sort(cmp);
  const best = ok[0];
  const others = rows
    .filter((r) => r !== best)
    .map((r) => ({ name: r.name, detail: r.detail, price: r.price, facts: r.facts, reason: r.why ?? lostTo(best!, r) }));
  return {
    criteria,
    candidates: rows.map(({ sku, name, price, detail, facts, why }) => ({ sku, name, price, detail, facts, fits: !why, ...(why && { reason: why }) })),
    recommended: best ? { sku: best.sku, name: best.name, price: best.price, reason: `${criteria.join(", ")} 조건에 맞는 ${ok.length}개 중 1순위` } : null,
    /** 주인 앱 결과 카드용 표 (finish_task result.picks[]에 그대로). 예약 주문의 order_ref는 에이전트가 chosen.order_ref로 붙인다 */
    pick: best
      ? { kind, label, total: rows.length, criteria, chosen: { name: best.name, detail: best.detail, price: best.price, facts: best.facts }, others }
      : null,
  };
}

/** 납품물 (견본). 검색 상품이면 조건으로 비교한 결과 */
export function goodsFor(sku: string, conditions: unknown): Record<string, unknown> {
  if (sku === "flight-search") return { comparison: compareFlights((conditions ?? {}) as FlightConditions), sample: true };
  if (sku === "hotel-search") return { comparison: compareHotels((conditions ?? {}) as HotelConditions), sample: true };
  const q = QUOTES[sku];
  if (q) return { title: q.title, rows: q.rows.map(([name, value, note]) => ({ name, value, note })), as_of: new Date().toISOString(), sample: true };
  const item = ALL.find((i) => i.sku === sku);
  return { item: item?.name ?? sku, ...(item?.details ?? {}), sample: true };
}

/**
 * 확인서 (주인 앱 "상세 보기"·예약 내역 페이지): { title, kind, lines:[{label, value}], confirmation, url? }.
 * 판매자가 만드는 값이다 (에이전트 글 아님). 데모 견본이라 실제 예약 번호가 아니다.
 */
export interface Receipt {
  title: string;
  kind: string;
  lines: { label: string; value: string }[];
  confirmation: string;
  url?: string;
}

export function receiptFor(sku: string, confirmation: string, conditions?: unknown): Receipt {
  const item = ALL.find((i) => i.sku === sku);
  const price = { label: "이용 금액", value: item ? `${item.price} USDC` : "-" };
  if (item?.details?.kind === "flight") {
    const r = flightRow(item);
    // 제목은 "HSK Air HK701" (앱이 항공사 이름을 여기서 읽는다)
    return { title: r.name, kind: "flight", confirmation, lines: [...r.facts.filter((f) => f.label !== "가격"), price] };
  }
  if (item?.details?.kind === "hotel") {
    const r = hotelRow(item);
    return {
      title: `${r.name} 1박`,
      kind: "hotel",
      confirmation,
      lines: [{ label: "체크인", value: "12/07 15:00" }, { label: "체크아웃", value: "12/08 11:00" }, ...r.facts.filter((f) => f.label !== "가격"), price],
    };
  }
  if (item?.details?.kind === "search") {
    // 검색 수수료 확인서에도 무엇을 받았는지(조건·후보·추천)를 남긴다
    const cmp = sku === "flight-search" ? compareFlights(conditions as FlightConditions) : compareHotels(conditions as HotelConditions);
    return {
      title: item.name,
      kind: "service",
      confirmation,
      lines: [
        { label: "조건", value: cmp.criteria.join(", ").slice(0, 200) },
        ...cmp.candidates.map((c) => ({ label: c.name.slice(0, 40), value: `${c.price} USDC · ${c.fits ? (c.sku === cmp.recommended?.sku ? "추천" : "조건 맞음") : c.reason}`.slice(0, 200) })),
        price,
      ],
    };
  }
  const q = QUOTES[sku];
  if (q) return { title: q.title, kind: "data", confirmation, lines: [...q.rows.map(([name, value, note]) => ({ label: name, value: `${value} (${note})` })), price] };
  return { title: item?.name ?? sku, kind: "service", confirmation, lines: [price] };
}

/**
 * 주인 앱 추천 칩 (조건형 부탁). 앱 코드에는 시나리오가 없다: 이 목록이 주인 API를 거쳐 추천으로만 뜬다.
 * answer: 데모 확인용 정답 (catalog.test.ts)
 */
export const TRAVEL_TASKS = [
  {
    id: "tokyo-trip",
    title: "도쿄 출장 항공권·숙소 예약",
    label:
      "12/7~8 도쿄 출장 가. 7일 09시 이후 출발, 8일 19시까지 서울 도착해야 해. 회의 장소는 신주쿠 Sample Tower야. 날씨랑 옷차림 알려 주고 항공권이랑 숙박 예약해 줘",
    answer: "flight-hk701 + hotel-hsk-shinjuku",
    /** 맡길 때 권하는 일 전체 예산 (검색 0.01×2 + 항공 0.42 + 숙소 0.38 = 0.82) */
    max_amount: "1.00",
  },
  { id: "flight-only", title: "도쿄 왕복 항공권 예약", label: "12/7 09시 이후 출발, 12/8 19시까지 서울 도착하는 도쿄 왕복 항공권 예약해 줘", answer: "flight-hk701", max_amount: "0.50" },
  { id: "hotel-near-venue", title: "회의 장소 근처 호텔 예약", label: "12/7 1박, 신주쿠 Sample Tower에서 제일 가까운 호텔로 0.5 USDC 안에서 예약해 줘", answer: "hotel-hsk-shinjuku", max_amount: "0.50" },
  { id: "trip-extras", title: "일본 eSIM·여행자 보험", label: "도쿄 출장용 일본 eSIM 3일권이랑 여행자 보험 2일 들어 줘", answer: "esim-japan-3d + travel-insurance-2d", max_amount: "0.50" },
  { id: "market-brief", title: "코스피 실시간 시세·리포트 요약", label: "오늘 코스피 상위 5종목 실시간 시세랑 삼성전자 최신 증권사 리포트 요약 받아서 정리해 줘", answer: "kospi-top5-realtime + analyst-report-005930", max_amount: "0.20" },
] as const;
