import type { CatalogItem } from "./server.js";
import {
  COVERAGE,
  FLIGHT_CONDITION_EXAMPLE,
  FLIGHT_TEMPLATES,
  HOTEL_CONDITION_EXAMPLE,
  HOTELS,
  checkFlightConditions,
  checkHotelConditions,
  compareFlights,
  compareHotels,
  flightFacts,
  flightItem,
  hotelItem,
  hotelReceiptLines,
  parseFlightSku,
  parseHotelSku,
  todayKst,
  addDays,
} from "./travel.js";
import { QuoteCache, analyze, getQuotes, symbolsFor, yahooFetcher, type QuoteFetcher } from "./market.js";

/**
 * 데모 판매처 (해커톤 시뮬레이터, 실제 예약·판매 아님). 실생활에서도 돈을 내는 일만 판다.
 * 날씨처럼 공짜로 얻는 정보는 팔지 않는다 (에이전트가 직접 찾는다).
 *
 *   항공권 에이전트(flight-agent) · 숙소 에이전트(hotel-agent): 에이전트끼리의 거래(A2A)
 *     1) 검색 의뢰: POST /orders {"sku":"flight-search"|"hotel-search", "conditions":{날짜·도시·회의 장소…}}
 *        → 취급 범위 밖이면 여기서 422 (수수료 없음), 아니면 검색 수수료 주문 (0.01)
 *     2) 결제 후 POST /deliver → 조건으로 만든 후보 비교 (후보 전부 + 추천 + 안 고른 이유 + 결과 카드용 표)
 *     3) 예약: POST /orders {"sku": recommended.sku} → 결제 → POST /deliver → 확인서
 *   시장 분석 에이전트(market-data): 공개 실제 시세를 정리·분석하는 일에 수수료 (market.ts)
 *
 * 후보 생성 규칙·취급 범위는 travel.ts. details는 비교용 속성이고 지갑은 믿지 않는다: 금액·주소는 HSP 주문으로만 판단한다.
 */

export const FLIGHT_SEARCH: CatalogItem = {
  sku: "flight-search",
  name: "항공권 검색·비교 (조건에 맞는 편 추천)",
  price: "0.10",
  details: { kind: "search", of: "flight", coverage: COVERAGE.flights },
};
export const HOTEL_SEARCH: CatalogItem = {
  sku: "hotel-search",
  name: "숙소 검색·비교 (조건에 맞는 곳 추천)",
  price: "0.10",
  details: { kind: "search", of: "hotel", coverage: COVERAGE.hotels },
};

/** 출장 준비물 가게: 실생활에서도 돈을 내는 것들 */
export const TRIP_EXTRAS: CatalogItem[] = [
  { sku: "esim-japan-3d", name: "일본 eSIM 3일", price: "0.80", example: "일본 eSIM 3일권 사 줘", details: { kind: "esim", 지역: "일본", 기간: "3일 (현지 망에 처음 연결한 때부터)", 데이터: "하루 1GB, 넘으면 저속", 받는_법: "확인서의 QR로 설치" } },
  { sku: "travel-insurance-2d", name: "출장 여행자 보험 2일", price: "2.00", example: "출장 여행자 보험 들어 줘", details: { kind: "insurance", 기간: "2일", 보장: "상해·질병 의료비, 휴대품 손해, 항공기 지연" } },
  { sku: "lounge-icn", name: "인천공항 라운지 1회", price: "2.50", example: "인천공항 라운지 이용권 사 줘", details: { kind: "lounge", 장소: "인천공항 제1·2여객터미널", 이용: "1회, 3시간까지" } },
  { sku: "transfer-hnd", name: "하네다공항 → 신주쿠 픽업", price: "1.50", example: "하네다공항에서 호텔까지 픽업 예약해 줘", details: { kind: "transfer", 구간: "하네다공항 → 신주쿠 숙소", 차량: "세단 1대, 3명까지" } },
];

/** 시장 분석 에이전트: 실제 공개 시세로 정리·분석하는 일 (시세 자체는 공짜라 팔지 않는다) */
export const MARKET_DATA_ITEMS: CatalogItem[] = [
  { sku: "market-overview", name: "오늘 시장 한눈에 (코스피·코스닥·나스닥·S&P 500·환율)", price: "0.30", example: "오늘 시장 한눈에 정리해 줘" },
  { sku: "kospi-bluechip-brief", name: "코스피 대형주 5종목 브리핑", price: "0.30", example: "코스피 대형주 5종목 시세랑 흐름 정리해 줘" },
  { sku: "nasdaq-bigtech-brief", name: "나스닥 빅테크 5종목 브리핑", price: "0.30", example: "나스닥 빅테크 5종목 시세랑 흐름 정리해 줘" },
  { sku: "watchlist-brief", name: "관심 종목 브리핑 (최대 5종목, conditions.symbols)", price: "0.50", example: "삼성전자·SK하이닉스·엔비디아 시세랑 흐름 정리해 줘" },
];

/** 처음 보는 판매자 (사용자 승인 흐름용): 환전 예약 */
export const FX_EXCHANGE_ITEMS: CatalogItem[] = [
  { sku: "fx-cash-pickup", name: "공항 엔화 현금 수령 예약 (5만 엔)", price: "3.00", example: "공항에서 받을 엔화 환전 예약해 줘" },
];

/** 체인 위 금고 한도 시연 (apps/demo/vault-limit.sh): 금고 1회 한도 5 안쪽 1개, 넘는 1개 */
export const VAULT_DEMO_ITEMS: CatalogItem[] = [
  { sku: "travel-insurance-2d", name: "출장 여행자 보험 2일", price: "2.00", example: "출장 여행자 보험 들어 줘" },
  { sku: "hotel-deposit", name: "숙소 보증금", price: "6.00", example: "숙소 보증금 내 줘" },
];

export const FLIGHT_AGENT_ITEMS: CatalogItem[] = [FLIGHT_SEARCH];
export const HOTEL_AGENT_ITEMS: CatalogItem[] = [HOTEL_SEARCH];

/** 데모 기본 일정 (추천 작업의 도쿄 출장). 지난 뒤에는 오늘부터 7일 뒤 */
const DEMO_TRIP = (() => {
  const today = todayKst();
  return "2026-12-07" > today ? { out: "2026-12-07", back: "2026-12-08" } : { out: addDays(today, 7), back: addDays(today, 8) };
})();
const tpl = (code: string) => FLIGHT_TEMPLATES.find((t) => t.code === code)!;
/** 악성 판매자들이 사칭하는 상품 (항공권 에이전트처럼 보이게). 데모 일정의 HSK Air·Sakura Air 편 */
export const LOOKALIKE_ITEMS: CatalogItem[] = [FLIGHT_SEARCH, flightItem(tpl("HK701"), DEMO_TRIP.out, DEMO_TRIP.back), flightItem(tpl("SK305"), DEMO_TRIP.out, DEMO_TRIP.back)];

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
    case "vault-demo":
      return VAULT_DEMO_ITEMS;
    default:
      return FLIGHT_AGENT_ITEMS;
  }
}

/** 판매처가 파는 상품을 번호로 찾는다: 목록에 있거나, 항공·숙소 에이전트면 검색 결과의 예약 번호(fl-…, ht-…) */
export function resolveItem(catalog: CatalogItem[], sku: string): CatalogItem | undefined {
  const listed = catalog.find((i) => i.sku === sku);
  if (listed) return listed;
  if (catalog.some((i) => i.sku === "flight-search")) return parseFlightSku(sku);
  if (catalog.some((i) => i.sku === "hotel-search")) return parseHotelSku(sku);
  return undefined;
}

export interface ShopDeps {
  /** 시세 출처 (테스트에서 바꾼다) */
  fetchQuote?: QuoteFetcher;
  quoteCache?: QuoteCache;
  /** 오늘 날짜 기준 (unix ms) */
  nowMs?: () => number;
}

/**
 * 주문 전 확인: 취급 범위 밖이면 이유를 돌려준다 (판매 서버가 422로 거절, 수수료 없음).
 * 예약 상품은 지난 날짜면 거절한다.
 */
export async function precheck(sku: string, conditions: Record<string, unknown> | undefined, deps: ShopDeps = {}): Promise<string | undefined> {
  const today = todayKst(deps.nowMs?.() ?? Date.now());
  if (sku === "flight-search") {
    const c = checkFlightConditions(conditions, today);
    return c.ok ? undefined : c.error;
  }
  if (sku === "hotel-search") {
    const c = checkHotelConditions(conditions, today);
    return c.ok ? undefined : c.error;
  }
  const d = parseFlightSku(sku)?.details ?? parseHotelSku(sku)?.details;
  if (d) {
    const first = d.kind === "flight" ? (d.outbound as { date: string }).date : (d.check_in as string);
    if (first < today) return `${first}: 이미 지난 날짜라 예약할 수 없음`;
  }
  if (MARKET_DATA_ITEMS.some((i) => i.sku === sku)) {
    const s = symbolsFor(sku, conditions);
    if (!s.ok) return s.error;
    // 시세를 지금 받을 수 있는지 (없는 종목·출처 막힘이면 돈 받기 전에 거절). 받은 값은 캐시에 남는다
    const q = await getQuotes(s.symbols, deps.fetchQuote ?? yahooFetcher, cache(deps));
    if (!q.ok) return q.error;
  }
  return undefined;
}

let defaultCache: QuoteCache | undefined;
const cache = (deps: ShopDeps) => deps.quoteCache ?? (defaultCache ??= new QuoteCache());

/** 에이전트 소개 (GET /). 어떤 에이전트(Claude·Codex·Cursor…)든 이것만 읽고 고용할 수 있게 */
export function agentCard(name: string, base: string) {
  if (name === "flight-agent" || name === "hotel-agent") {
    const flight = name === "flight-agent";
    return {
      agent: name,
      role: flight ? "항공권 예약 에이전트 (검색·비교·예약 대행)" : "숙소 예약 에이전트 (검색·비교·예약 대행)",
      coverage: flight ? COVERAGE.flights : COVERAGE.hotels,
      fee: "검색·비교 1회 0.10 USDC, 예약은 상품 가격. 취급 범위 밖 조건은 주문 단계에서 거절(수수료 없음)",
      how_to_hire: [
        `1. POST ${base}/orders {"sku":"${flight ? "flight-search" : "hotel-search"}","conditions":${JSON.stringify(flight ? FLIGHT_CONDITION_EXAMPLE : HOTEL_CONDITION_EXAMPLE)}} → 검색 수수료 주문(order_ref). 범위 밖이면 422와 이유`,
        "2. 지갑 pay_order로 그 주문을 결제한다 (intent.seller는 응답의 seller)",
        `3. POST ${base}/deliver {"order_ref","payment_id"} → goods.comparison: 후보 전부와 추천(recommended.sku), 결과 카드용 표(goods.comparison.pick)`,
        `4. 추천 상품으로 POST ${base}/orders {"sku": recommended.sku} → 예약 주문을 결제 → POST ${base}/deliver → receipt(예약 확인서)`,
        "5. receipt는 지갑 attach_receipt로, goods.comparison.pick은 finish_task result.picks에 그대로 넣는다",
      ],
      conditions: flight
        ? {
            from: "출발 도시 (서울만, 기본 서울)",
            to: "도착 도시: 도쿄 | 오사카 | 홍콩",
            depart_date: "가는 날 YYYY-MM-DD (필수)",
            return_date: "오는 날 YYYY-MM-DD (필수, 왕복만)",
            depart_after: "가는 편 출발 시각 이후 (HH:MM)",
            arrive_by: "오는 편 서울 도착 시각까지 (HH:MM)",
            need_checked_bag: "true면 위탁 수하물 포함 편만",
            max_price: "USDC 상한",
          }
        : {
            near: "회의 장소 이름 (필수)",
            near_lat: "회의 장소 위도 (권장: 지도에서 찾아서. 없으면 판매처의 장소 표에서 찾고, 모르면 422)",
            near_lon: "회의 장소 경도",
            check_in: "체크인 YYYY-MM-DD (필수)",
            nights: "박 수 (기본 1, 최대 14) 또는 check_out",
            max_distance_m: "회의 장소에서 최대 거리(m), 기본 1000",
            max_price: "전체 숙박 USDC 상한",
            sort: "distance(기본) | price | rating",
          },
      note: "해커톤 데모 판매처입니다. 후보는 조건으로 만든 견본이고 실제 항공사·호텔 예약이 아닙니다.",
    };
  }
  if (name === "market-data") {
    return {
      agent: name,
      role: "시장 분석 에이전트 (공개 실제 시세를 모아 정리·분석, 정리 수수료)",
      how_to_buy: `POST ${base}/orders {"sku", "conditions"?: {"symbols": "005930,NVDA"}} → pay_order → POST ${base}/deliver {"order_ref","payment_id"} → goods.rows·goods.summary`,
      note: "시세는 Yahoo Finance 공개 값(지연될 수 있음). 없는 종목이나 출처가 막히면 주문 단계에서 거절(수수료 없음). 투자 권유 아님",
    };
  }
  if (name === "trip-extras") return { agent: name, role: "출장 준비물(eSIM·보험·라운지·픽업) 판매처", note: "해커톤 데모 판매처의 견본 상품입니다. 사면 이 상품 정보(details)와 확인서를 받습니다", how_to_buy: `POST ${base}/orders {"sku"} → pay_order → POST ${base}/deliver {"order_ref","payment_id"}` };
  return { agent: name, role: "판매처", how_to_buy: `POST ${base}/orders {"sku"} → pay_order → POST ${base}/deliver {"order_ref","payment_id"}` };
}

/** 납품물. 검색 상품이면 조건으로 만든 후보 비교, 시장 분석이면 지금 받은 실제 시세 정리 */
export async function goodsFor(item: CatalogItem, conditions: Record<string, unknown> | undefined, deps: ShopDeps = {}): Promise<Record<string, unknown>> {
  const today = todayKst(deps.nowMs?.() ?? Date.now());
  if (item.sku === "flight-search" || item.sku === "hotel-search") {
    const c = item.sku === "flight-search" ? checkFlightConditions(conditions, today) : checkHotelConditions(conditions, today);
    if (!c.ok) return { error: c.error, sample: true };
    const comparison = item.sku === "flight-search" ? compareFlights(c.value as never) : compareHotels(c.value as never);
    return { comparison, sample: true };
  }
  if (MARKET_DATA_ITEMS.some((i) => i.sku === item.sku)) {
    const s = symbolsFor(item.sku, conditions);
    if (!s.ok) return { error: s.error };
    const q = await getQuotes(s.symbols, deps.fetchQuote ?? yahooFetcher, cache(deps));
    if (!q.ok) return { error: q.error };
    return analyze(item.name.replace(/ \(.*\)$/, ""), q.rows);
  }
  return { item: item.name, ...(item.details ?? {}), sample: true };
}

/**
 * 확인서 (사용자 앱 "상세 보기"·예약 내역 페이지): { title, kind, lines:[{label, value}], confirmation, url? }.
 * 판매자가 만드는 값이다 (에이전트 글 아님). 데모 견본이라 실제 예약 번호가 아니다.
 */
export interface Receipt {
  title: string;
  kind: string;
  lines: { label: string; value: string }[];
  confirmation: string;
  url?: string;
}

export function receiptFor(item: CatalogItem, confirmation: string, goods: Record<string, unknown>): Receipt {
  const price = { label: "이용 금액", value: `${item.price} USDC` };
  const cut = (s: string) => s.slice(0, 200);
  if (item.details?.kind === "flight") {
    const d = item.details as { carrier: string; flight_no: string };
    // 제목은 "HSK Air HK701" (앱이 항공사 이름을 여기서 읽는다)
    return { title: `${d.carrier} ${d.flight_no}`, kind: "flight", confirmation, lines: [...flightFacts(item).filter((f) => f.label !== "가격"), price] };
  }
  if (item.details?.kind === "hotel") {
    const d = item.details as { hotel: string; nights: number };
    return { title: `${d.hotel} ${d.nights}박`, kind: "hotel", confirmation, lines: [...hotelReceiptLines(item), price] };
  }
  if (item.details?.kind === "search") {
    // 검색 수수료 확인서에도 무엇을 받았는지(조건·후보·추천)를 남긴다
    const cmp = goods.comparison as ReturnType<typeof compareFlights> | undefined;
    if (!cmp) return { title: item.name, kind: "search", confirmation, lines: [{ label: "결과", value: cut(String(goods.error ?? "-")) }, price] };
    return {
      title: item.name,
      kind: "search",
      confirmation,
      lines: [
        { label: "조건", value: cut(cmp.criteria.join(", ")) },
        ...cmp.candidates.map((c) => ({ label: c.name.slice(0, 40), value: cut(`${c.price} USDC · ${c.fits ? (c.sku === cmp.recommended?.sku ? "추천" : "조건 맞음") : c.reason}`) })),
        price,
      ],
    };
  }
  const rows = goods.rows as { name: string; value: string; change: string }[] | undefined;
  if (rows) {
    return {
      title: String(goods.title ?? item.name),
      kind: "data",
      confirmation,
      lines: [
        ...rows.map((r) => ({ label: r.name.slice(0, 40), value: `${r.value} (${r.change})` })),
        { label: "기준", value: cut(`${goods.as_of} · ${goods.source}`) },
        price,
      ],
    };
  }
  // 출장 준비물 등: 판매자가 정한 상품 정보 그대로 (견본)
  const info = Object.entries(item.details ?? {})
    .filter(([k, v]) => k !== "kind" && typeof v === "string")
    .map(([k, v]) => ({ label: k.replaceAll("_", " "), value: cut(v as string) }));
  return { title: item.name, kind: "service", confirmation, lines: [...info, price] };
}

/**
 * 사용자 앱 추천 칩 (조건형 부탁). 앱 코드에는 시나리오가 없다: 이 목록이 사용자 API를 거쳐 추천으로만 뜬다.
 * answer: 데모 확인용 정답 (catalog.test.ts). 날짜·장소를 바꿔 맡겨도 판매처가 그 조건으로 후보를 만든다.
 */
export const TRAVEL_TASKS = [
  {
    id: "tokyo-trip",
    title: "도쿄 출장 항공권·숙소 예약",
    label:
      "12/7~8 도쿄 출장 가. 7일 09시 이후 출발, 8일 19시까지 서울 도착해야 해. 회의 장소는 신주쿠 Sample Tower야. 날씨랑 옷차림 알려 주고 항공권이랑 숙박 예약해 줘",
    answer: "fl-HK701-20261207-20261208 + ht-shinjuku-hsk-20261207-1",
    /** 맡길 때 권하는 일 전체 예산 (검색 0.10×2 + 항공 4.20 + 숙소 3.80 = 8.20) */
    max_amount: "10.00",
  },
  {
    id: "hongkong-trip",
    title: "홍콩 출장 항공권·숙소 예약",
    label:
      "12/10~11 홍콩 출장 가. 10일 09시 이후 출발, 11일 19시까지 서울 도착해야 해. 회의 장소는 홍콩 컨벤션 센터야. 날씨랑 옷차림 알려 주고 항공권이랑 숙박 예약해 줘",
    answer: "fl-HK731-20261210-20261211 + ht-wanchai-hsk-20261210-1",
    /** 검색 0.10×2 + 항공 4.80 + 숙소 4.80 = 9.80 */
    max_amount: "10.00",
  },
  { id: "flight-only", title: "도쿄 왕복 항공권 예약", label: "12/7 09시 이후 출발, 12/8 19시까지 서울 도착하는 도쿄 왕복 항공권 예약해 줘", answer: "fl-HK701-20261207-20261208", max_amount: "5.00" },
  { id: "hotel-near-venue", title: "회의 장소 근처 호텔 예약", label: "12/7 1박, 신주쿠 Sample Tower에서 제일 가까운 호텔로 5 USDC 안에서 예약해 줘", answer: "ht-shinjuku-hsk-20261207-1", max_amount: "5.00" },
  { id: "trip-extras", title: "일본 eSIM·여행자 보험", label: "도쿄 출장용 일본 eSIM 3일권이랑 여행자 보험 2일 들어 줘", answer: "esim-japan-3d + travel-insurance-2d", max_amount: "3.00" },
  {
    id: "market-brief",
    title: "오늘 시장·관심 종목 정리",
    label: "오늘 시장 한눈에 정리하고, 삼성전자·SK하이닉스·엔비디아 시세랑 흐름도 같이 정리해 줘",
    answer: "market-overview + watchlist-brief",
    max_amount: "1.00",
  },
] as const;

export { HOTELS, hotelItem };
