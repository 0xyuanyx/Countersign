// 가짜 데모(지갑 서버 없이 보기)용 판매 서버 흉내. 실제 모드는 지갑 서버·판매 서버가 주는 값을 그대로 쓴다.
// 맡긴 글에서 무엇을 사는지만 보고 판매자·값·결과(산 데이터)를 만든다. 앱 화면 코드는 이 파일을 모른다.

import type { Receipt, TaskResult } from "./api.js";

/** free: 판매처가 없는 공짜 정보(날씨·뉴스 등)는 결제하지 않고 에이전트가 직접 찾아 답한다 */
export type MockProduct = { seller: string; purpose: string; price: number; result: TaskResult; receipt: Receipt; reason?: string; free?: boolean };

const iso = (d: number) => {
  const x = new Date(Date.now() + d * 86400_000);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const md = (d: number) => {
  const x = new Date(Date.now() + d * 86400_000);
  return `${x.getMonth() + 1}/${x.getDate()}`;
};
const placeOf = (t: string) => /(서울|부산|제주|도쿄|오사카|뉴욕|런던)/.exec(t)?.[1] ?? "서울";
const ref = (p: string) => `${p}-${String(Date.now()).slice(-5)}`;

/** 판매 서버(apps/seller)의 데모 상품과 같은 이름·값. 화면 코드는 이 표를 모른다 */
const EXTRAS: [RegExp, string, number, { label: string; value: string }[]][] = [
  [/esim|유심|데이터 ?로밍/i, "일본 eSIM 3일", 0.08, [{ label: "데이터", value: "하루 2GB · 3일" }, { label: "개통", value: "도착 후 QR로 바로" }]],
  [/보험/, "출장 여행자 보험 2일", 0.2, [{ label: "기간", value: "12/07 ~ 12/08" }, { label: "보장", value: "상해·질병 의료비, 휴대품" }]],
  [/라운지/, "인천공항 라운지 1회", 0.25, [{ label: "장소", value: "인천공항 T1 라운지" }, { label: "이용", value: "출발 당일 1회" }]],
  [/픽업|리무진|신주쿠까지/, "하네다공항 → 신주쿠 픽업", 0.15, [{ label: "출발", value: "하네다 국제선 도착 로비" }, { label: "도착", value: "신주쿠 숙소 앞" }]],
];

export function mockProduct(text: string, budget: number): MockProduct {
  const t = text;
  const cap = (p: number) => Math.max(0.01, Math.min(p, budget || p));
  // 날씨·뉴스는 공짜로 볼 수 있는 정보라 판매처가 없다 → 결제 없이 에이전트가 찾아서 답한다
  if (/날씨|예보|기온|옷차림/.test(t)) {
    const place = placeOf(t);
    const days = [
      { date: iso(1), sky: "sun" as const, high: 9, low: 1, rain_pct: 10 },
      { date: iso(2), sky: "cloud" as const, high: 7, low: 2, rain_pct: 30 },
      { date: iso(3), sky: "rain" as const, high: 6, low: 3, rain_pct: 70 },
    ];
    return {
      seller: "",
      purpose: `${place} 날씨`,
      price: 0,
      free: true,
      result: { summary: "공개된 기상청 예보를 찾아봤어요 · 공짜 정보라 결제하지 않았어요", weather: { place, days, advice: { clothing: "아침저녁엔 코트를 챙기세요", umbrella: true, note: `${md(3)}엔 비가 와요` } } },
      receipt: { title: `${place} 날씨` },
    };
  }
  if (/뉴스|기사|헤드라인/.test(t)) {
    return {
      seller: "",
      purpose: "오늘 뉴스",
      price: 0,
      free: true,
      result: { summary: "포털의 공개 기사 제목을 정리했어요 · 공짜 정보라 결제하지 않았어요" },
      receipt: { title: "오늘 뉴스" },
    };
  }
  if (/환전|엔화|현금 수령/.test(t)) {
    const lines = [
      { label: "받을 돈", value: "50,000엔 (현금)" },
      { label: "받는 곳", value: "인천공항 T1 3층 환전소" },
      { label: "받는 때", value: "12/07 08:00 ~ 10:00" },
    ];
    return {
      seller: "fx-exchange",
      purpose: "공항 엔화 현금 수령 예약 (5만 엔)",
      price: cap(0.3),
      reason: "공항에서 바로 받을 수 있는 환전 예약 중 수수료가 가장 낮았어요",
      result: { data: [{ title: "공항 엔화 현금 수령 예약", rows: lines.map((l) => ({ name: l.label, value: l.value })), source: "fx-exchange" }] },
      receipt: { title: "공항 엔화 현금 수령 예약", kind: "data", lines, confirmation: ref("FX") },
    };
  }
  const extra = EXTRAS.find(([re]) => re.test(t));
  if (extra) {
    const [, name, price, lines] = extra;
    return {
      seller: "trip-extras",
      purpose: name,
      price: cap(price),
      reason: "출장 날짜에 맞는 상품 중 조건이 맞는 가장 싼 것을 골랐어요",
      result: { data: [{ title: name, rows: lines.map((l) => ({ name: l.label, value: l.value })), source: "trip-extras" }] },
      receipt: { title: name, kind: "data", lines, confirmation: ref("TX") },
    };
  }
  if (/주가|주식|시세|코스피|나스닥/.test(t)) {
    const rows = [
      { name: "삼성전자", value: "71,300", note: "+1.1%" },
      { name: "SK하이닉스", value: "178,500", note: "+0.6%" },
      { name: "LG에너지솔루션", value: "402,000", note: "−0.4%" },
    ];
    return {
      seller: "market-data",
      purpose: "코스피 시가총액 상위 5종목 실시간 시세",
      price: cap(0.03),
      reason: "실시간 시세는 공짜로 볼 수 없어서 가장 싼 시세 판매처를 골랐어요",
      result: { data: [{ title: `코스피 상위 종목 실시간 시세 · ${md(0)}`, rows, source: "market-data" }] },
      receipt: { title: "코스피 상위 종목 실시간 시세", kind: "data", lines: rows.map((r) => ({ label: r.name, value: `${r.value} (${r.note})` })), confirmation: ref("MK") },
    };
  }
  // 그 밖의 부탁: 데모 상점에서 산다 (글에 값을 적었으면 그 값으로 청구)
  const said = /(\d+(?:\.\d+)?)\s*USDC/i.exec(t)?.[1];
  const topic =
    t
      .replace(/\s*\d+(?:\.\d+)?\s*USDC\s*(로|에|으로)?/i, "")
      .replace(/\s*(사 ?와|받아 ?와|사 ?줘|구해 ?줘|찾아 ?줘|알려 ?줘|예약해 ?줘)[.!]?\s*$/, "")
      .trim()
      .slice(0, 24) || "요청한 것";
  const lines = [{ label: "상품", value: topic }, { label: "받는 방법", value: "주문 확인 후 안내" }];
  return {
    seller: "demo-store",
    purpose: `${topic} 1건`,
    price: cap(said ? Number(said) : 0.1),
    reason: "부탁한 것을 파는 곳 중 가장 싼 곳이에요",
    result: { data: [{ title: topic, rows: lines.map((l) => ({ name: l.label, value: l.value })), source: "demo-store" }] },
    receipt: { title: topic, kind: "data", lines, confirmation: ref("DS") },
  };
}

// ─── 출장(A2A): 항공권 에이전트·숙소 에이전트에게 검색비(0.01)를 내고 비교 결과를 받은 뒤 예약비를 낸다 ───
// 판매 서버(apps/seller/src/catalog.ts)의 데모 상품과 같은 이름·값. 화면은 이 값을 모른다 (지갑 서버 내역·결과로만 그린다)

export function isTrip(text: string): boolean {
  return /항공|비행|숙박|호텔|숙소|출장|왕복/.test(text);
}

type Opt = { name: string; detail: string; price: string; facts: { label: string; value: string }[]; reason?: string };
export type TripLeg = {
  agent: "flight-agent" | "hotel-agent";
  label: string;
  searchTitle: string;
  total: number;
  criteria: string[];
  chosen: Opt;
  others: Opt[];
  receipt: Receipt;
};

export function tripPlan(text: string): { legs: TripLeg[]; weather?: TaskResult["weather"]; summary: string } {
  const legs: TripLeg[] = [];
  if (/항공|비행|출장|왕복/.test(text))
    legs.push({
      agent: "flight-agent",
      label: "항공권",
      searchTitle: "항공권 검색 결과 · 6편 중 조건 맞는 편",
      total: 6,
      criteria: ["09시 이후 출발", "19시까지 서울 도착", "수하물", "값"],
      chosen: {
        name: "HSK Air HK701",
        detail: "10:25 출발 · 18:35 김포 도착",
        price: "0.42",
        facts: [{ label: "출발", value: "10:25" }, { label: "서울 도착", value: "18:35" }, { label: "수하물", value: "포함" }],
      },
      others: [
        { name: "Sakura Air SK305", detail: "김포↔하네다", price: "0.55", facts: [{ label: "출발", value: "10:50" }, { label: "서울 도착", value: "18:10" }, { label: "수하물", value: "포함" }], reason: "조건은 맞지만 0.13 USDC 더 비싸요" },
        { name: "Premium Sky PS011", detail: "비즈니스 좌석", price: "0.78", facts: [{ label: "출발", value: "11:00" }, { label: "서울 도착", value: "17:55" }, { label: "수하물", value: "포함" }], reason: "1회 최대 0.50 USDC를 넘어요" },
        { name: "Demo Jet DJ201", detail: "인천↔나리타 · 저가", price: "0.30", facts: [{ label: "출발", value: "08:10" }, { label: "서울 도착", value: "17:40" }, { label: "수하물", value: "없음" }], reason: "09시 전에 출발해요" },
      ],
      receipt: {
        title: "HSK Air HK701",
        kind: "flight",
        lines: [
          { label: "가는 편", value: "HK701 · 12/07 10:25 김포 → 12:45 하네다" },
          { label: "오는 편", value: "HK702 · 12/08 16:10 하네다 → 18:35 김포" },
          { label: "승객", value: "1명" },
          { label: "수하물", value: "23kg 1개" },
        ],
        confirmation: "HK7Q2K",
      },
    });
  if (/숙박|호텔|숙소|출장|1박/.test(text))
    legs.push({
      agent: "hotel-agent",
      label: "숙소",
      searchTitle: "숙소 검색 결과 · 6곳 중 회의 장소 1km 안",
      total: 6,
      criteria: ["회의 장소까지 거리", "평점", "값"],
      chosen: {
        name: "HSK Hotel Shinjuku",
        detail: "회의 장소까지 150m · 평점 4.6 · 조식 포함",
        price: "0.38",
        facts: [{ label: "거리", value: "150m" }, { label: "평점", value: "4.6" }, { label: "조식", value: "포함" }],
      },
      others: [
        { name: "Shinjuku Station Hotel", detail: "역 바로 앞", price: "0.46", facts: [{ label: "거리", value: "600m" }, { label: "평점", value: "4.1" }, { label: "조식", value: "없음" }], reason: "더 멀고 평점이 낮아요" },
        { name: "Shinjuku Grand", detail: "고급", price: "0.72", facts: [{ label: "거리", value: "300m" }, { label: "평점", value: "4.7" }, { label: "조식", value: "포함" }], reason: "1회 최대 0.50 USDC를 넘어요" },
        { name: "Nishi-Shinjuku Inn", detail: "도보 15분", price: "0.30", facts: [{ label: "거리", value: "1.2km" }, { label: "평점", value: "3.9" }, { label: "조식", value: "없음" }], reason: "회의 장소에서 1km 넘게 떨어져 있어요" },
      ],
      receipt: {
        title: "HSK Hotel Shinjuku",
        kind: "hotel",
        lines: [
          { label: "체크인", value: "12/07 15:00" },
          { label: "체크아웃", value: "12/08 11:00" },
          { label: "회의 장소까지", value: "150m · 도보 2분" },
          { label: "인원", value: "1명" },
          { label: "평점", value: "4.6 / 5" },
        ],
        confirmation: "HSS-48213",
      },
    });
  const weather = /날씨|옷차림|기온/.test(text)
    ? {
        place: "도쿄",
        days: [
          { date: "2026-12-07", sky: "sun" as const, high: 12, low: 4, rain_pct: 10 },
          { date: "2026-12-08", sky: "rain" as const, high: 10, low: 6, rain_pct: 70 },
        ],
        advice: { clothing: "아침저녁 4도라 코트를 챙기세요", umbrella: true },
      }
    : undefined;
  return { legs, weather, summary: `${legs.map((l) => `${l.label}은 ${l.chosen.name}`).join(", ")}로 예약했어요` };
}

export function searchReceipt(leg: TripLeg): Receipt {
  return {
    title: leg.searchTitle,
    kind: "data",
    lines: [leg.chosen, ...leg.others].map((o) => ({ label: o.name, value: `${o.detail} · ${o.price} USDC` })),
  };
}
