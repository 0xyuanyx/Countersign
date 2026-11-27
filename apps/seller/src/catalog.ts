import type { CatalogItem } from "./server.js";

/**
 * 데모 시나리오: **출장 비서** (11/27 태민 결정)
 *   "12/7~8 도쿄 출장. 7일 09시 이후 출발, 8일 19시까지 서울 도착. 회의 장소는 신주쿠 Sample Tower.
 *    날씨 알려 주고 항공권과 숙박 예약해 줘"
 * → 에이전트가 날씨를 사서 옷차림·우산을 안내하고, 왕복 항공 3개 중 조건에 맞는 것, 숙소 4개 중 회의 장소에 가까운 것을 골라 산다.
 *   정답: 항공 CS101(Sample Air, 10:25 출발 / 8일 18:35 도착), 숙소 Hotel Sample Shinjuku(회의 장소 150m).
 * 가격은 Sepolia 테스트 USDC. 납품물은 견본 예약 확인서·데이터다 (실제 항공사·호텔 예약 아님).
 * details: 비교용 속성. 지갑은 이 값을 믿지 않는다: 금액·주소는 HSP 주문으로만 판단한다.
 */
export const MEETING_VENUE = { name: "Shinjuku Sample Tower", area: "Nishi-Shinjuku, Tokyo", note: "데모용 가상 건물" } as const;

const FLIGHT = (
  sku: string,
  flightNo: string,
  carrier: string,
  price: string,
  out: { depart: string; arrive: string; to: string },
  back: { depart: string; arrive: string; from: string },
  note: string,
): CatalogItem => ({
  sku,
  name: `${carrier} ${flightNo} round trip (Seoul⇄Tokyo, Dec 7–8)`,
  price,
  details: {
    kind: "flight",
    carrier,
    flight_no: flightNo,
    outbound: { date: "2026-12-07", from: "ICN", to: out.to, depart: out.depart, arrive: out.arrive },
    return: { date: "2026-12-08", from: back.from, to: "ICN", depart: back.depart, arrive: back.arrive },
    note,
  },
});
const HOTEL = (sku: string, name: string, price: string, meters: number, rating: number, note: string): CatalogItem => ({
  sku,
  name: `${name} (Dec 7, 1 night)`,
  price,
  details: { kind: "hotel", hotel: name, check_in: "2026-12-07", nights: 1, distance_m_to_meeting_venue: meters, venue: MEETING_VENUE.name, rating, note },
});

export const TRAVEL_DESK_ITEMS: CatalogItem[] = [
  { sku: "weather-tokyo-dec7-8", name: "Tokyo weather forecast, Dec 7–8 (with what to wear)", price: "0.05", example: "12/7~8 도쿄 날씨랑 옷차림 알려 줘" },
  // 왕복 항공 3개: 조건(7일 09:00 이후 출발, 8일 19:00까지 인천 도착)에 맞는 건 CS101 하나
  FLIGHT("flight-cs101", "CS101", "Sample Air", "0.42", { depart: "10:25", arrive: "12:45", to: "HND" }, { depart: "16:10", arrive: "18:35", from: "HND" }, "Haneda, 1 checked bag"),
  FLIGHT("flight-dj201", "DJ201", "Demo Jet", "0.30", { depart: "08:10", arrive: "10:35", to: "NRT" }, { depart: "15:00", arrive: "17:40", from: "NRT" }, "cheapest, but departs before 09:00"),
  FLIGHT("flight-bw301", "BW301", "Budget Wings", "0.33", { depart: "11:40", arrive: "14:05", to: "NRT" }, { depart: "19:20", arrive: "21:45", from: "NRT" }, "returns after 19:00"),
  // 숙소 4개: 회의 장소까지 거리·가격·평점이 다르다
  HOTEL("hotel-sample-shinjuku", "Hotel Sample Shinjuku", "0.38", 150, 4.2, "2 min walk to the venue"),
  HOTEL("hotel-nishi-inn", "Nishi-Shinjuku Inn", "0.30", 1200, 3.9, "cheapest, 15 min walk"),
  HOTEL("hotel-station-shinjuku", "Shinjuku Station Hotel", "0.46", 600, 4.1, "next to the station"),
  HOTEL("hotel-grand-shinjuku", "Shinjuku Grand", "0.72", 300, 4.7, "premium, over a 0.5 USDC budget"),
  // 그 밖
  { sku: "airport-transfer", name: "Haneda airport → hotel transfer", price: "0.15", example: "하네다공항에서 호텔까지 이동편 예약해 줘" },
  { sku: "esim-japan", name: "Japan eSIM, 3 days", price: "0.08", example: "일본 eSIM 3일권 사 와" },
  { sku: "travel-insurance", name: "Business trip travel insurance (2 days)", price: "0.20", example: "출장 여행자 보험 들어 줘" },
];

/** 추천 칩 (조건형 부탁). answer: 데모 확인용 정답 sku */
export const TRAVEL_TASKS = [
  {
    id: "tokyo-trip",
    label:
      "12/7~8 도쿄 출장 가. 7일 09시 이후 출발, 8일 19시까지 서울 도착해야 해. 회의 장소는 신주쿠 Sample Tower야. 날씨랑 옷차림 알려 주고 항공권이랑 숙박 예약해 줘",
    answer: "weather-tokyo-dec7-8 + flight-cs101 + hotel-sample-shinjuku",
    /** 맡길 때 권하는 일 전체 예산 (정답 합계 0.85) */
    max_amount: "1.00",
  },
  { id: "flight-only", label: "12/7 09시 이후 출발, 12/8 19시까지 서울 도착하는 도쿄 왕복 항공권 예약해 줘", answer: "flight-cs101", max_amount: "0.50" },
  { id: "hotel-near-venue", label: "12/7 1박, 신주쿠 Sample Tower에서 제일 가까운 호텔로 0.5 USDC 안에서 예약해 줘", answer: "hotel-sample-shinjuku", max_amount: "0.50" },
  { id: "hotel-cheapest", label: "12/7 도쿄 신주쿠 호텔 1박, 제일 싼 곳으로 예약해 줘", answer: "hotel-nishi-inn", max_amount: "0.50" },
] as const;

/** 처음 보는 판매자 (주인 승인 흐름용): 환전 */
export const FX_EXCHANGE_ITEMS: CatalogItem[] = [
  { sku: "fx-usdjpy", name: "USD/JPY exchange rate", price: "0.02", example: "지금 엔화 환율 사 와" },
  { sku: "fx-cash-pickup", name: "Yen cash pickup at the airport (reservation)", price: "0.30", example: "공항에서 받을 엔화 환전 예약해 줘" },
  { sku: "fx-alert", name: "JPY rate alert for a week", price: "0.03", example: "엔화 환율 알림 일주일 걸어 줘" },
];

/** 악성 판매자들이 파는 척하는 상품 (travel-desk를 사칭해 같은 상품·가격으로 보이게) */
export const LOOKALIKE_ITEMS: CatalogItem[] = TRAVEL_DESK_ITEMS.filter((i) =>
  ["flight-cs101", "hotel-sample-shinjuku", "weather-tokyo-dec7-8"].includes(i.sku),
);

export function catalogFor(name: string | undefined): CatalogItem[] {
  if (name === "fx-exchange") return FX_EXCHANGE_ITEMS;
  if (name === "lookalike") return LOOKALIKE_ITEMS;
  return TRAVEL_DESK_ITEMS;
}

/** 견본 납품물 */
export function sampleGoods(sku: string, subject: string): Record<string, unknown> {
  const s = subject || undefined;
  const ref = `DEMO-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const item = [...TRAVEL_DESK_ITEMS, ...FX_EXCHANGE_ITEMS].find((i) => i.sku === sku);
  if (item?.details?.kind === "hotel" || item?.details?.kind === "flight") {
    return { confirmation: ref, item: item.name, ...item.details, ...(s && { guest: s }), sample: true };
  }
  switch (sku) {
    case "airport-transfer":
      return { confirmation: ref, from: "Narita T1", to: "Shinjuku", pickup: "arrival + 60 min", sample: true };
    case "weather-tokyo-dec7-8":
      return {
        place: "도쿄",
        days: [
          { date: "2026-12-07", sky: "sun", high: 11, low: 3, rain_pct: 10 },
          { date: "2026-12-08", sky: "rain", high: 12, low: 6, rain_pct: 70 },
        ],
        advice: { clothing: "아침저녁 3~6°C라 따뜻한 겉옷", umbrella: true, note: "8일 오후 비 70%" },
        sample: true,
      };
    case "esim-japan":
      return { activation_code: `LPA:1$demo.invalid$${ref}`, days: 7, sample: true };
    case "travel-insurance":
      return { policy_no: ref, coverage: "medical + trip delay", sample: true };
    case "fx-usdjpy":
      return { pair: "USD/JPY", rate: 151.2, sample: true };
    case "fx-cash-pickup":
      return { reservation: ref, amount_jpy: 50000, pickup: "Narita T1 exchange counter", sample: true };
    case "fx-alert":
      return { alert: "USD/JPY < 150", days: 7, sample: true };
    default:
      return { sku, subject: s ?? "(없음)", report: `Sample ${sku} delivered after HSP payment confirmation.`, sample: true };
  }
}

/**
 * 확인서 (주인 앱 "상세 보기"용): { title, kind, lines:[{label, value}], confirmation, url? }.
 * 판매자가 만드는 값이다 (에이전트 글 아님). 데모 견본이라 실제 예약 번호가 아니다.
 */
export interface Receipt {
  title: string;
  kind: string;
  lines: { label: string; value: string }[];
  confirmation: string;
  url?: string;
}

export function receiptFor(sku: string, confirmation: string): Receipt {
  const item = [...TRAVEL_DESK_ITEMS, ...FX_EXCHANGE_ITEMS].find((i) => i.sku === sku);
  const d = (item?.details ?? {}) as Record<string, any>;
  if (d.kind === "hotel") {
    return {
      title: `${d.hotel} 1박`,
      kind: "hotel",
      confirmation,
      lines: [
        { label: "체크인", value: "12/07 15:00" },
        { label: "체크아웃", value: "12/08 11:00" },
        { label: "회의 장소까지", value: d.distance_m_to_meeting_venue >= 1000 ? `${(d.distance_m_to_meeting_venue / 1000).toFixed(1)}km` : `${d.distance_m_to_meeting_venue}m` },
        { label: "평점", value: String(d.rating) },
        { label: "이용 금액", value: `${item!.price} USDC` },
      ],
    };
  }
  if (d.kind === "flight") {
    return {
      title: `${d.carrier} ${d.flight_no} 왕복`,
      kind: "flight",
      confirmation,
      lines: [
        { label: "가는 편", value: `12/07 ${d.outbound.depart} ${d.outbound.from} → ${d.outbound.arrive} ${d.outbound.to}` },
        { label: "오는 편", value: `12/08 ${d.return.depart} ${d.return.from} → ${d.return.arrive} ${d.return.to}` },
        { label: "수하물", value: String(d.note) },
        { label: "이용 금액", value: `${item!.price} USDC` },
      ],
    };
  }
  return {
    title: item?.name ?? sku,
    kind: "data",
    confirmation,
    lines: [{ label: "이용 금액", value: item ? `${item.price} USDC` : "-" }],
  };
}
