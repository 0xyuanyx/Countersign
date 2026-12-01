// 가짜 데모(지갑 서버 없이 보기)용 판매 서버 흉내. 실제 모드는 지갑 서버·판매 서버가 주는 값을 그대로 쓴다.
// 맡긴 글에서 무엇을 사는지만 보고 판매자·값·결과(산 데이터)를 만든다. 앱 화면 코드는 이 파일을 모른다.

import type { Receipt, TaskResult } from "./api.js";

export type MockProduct = { seller: string; purpose: string; price: number; result: TaskResult; receipt: Receipt };

const iso = (d: number) => {
  const x = new Date(Date.now() + d * 86400_000);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const md = (d: number) => {
  const x = new Date(Date.now() + d * 86400_000);
  return `${x.getMonth() + 1}/${x.getDate()}`;
};
const placeOf = (t: string) => /(서울|부산|제주|도쿄|오사카|뉴욕|런던)/.exec(t)?.[1] ?? "서울";

export function mockProduct(text: string, budget: number): MockProduct {
  const t = text;
  const cap = (p: number) => Math.max(0.01, Math.min(p, budget || p));
  if (/날씨|예보|기온|옷차림/.test(t)) {
    const place = placeOf(t);
    const days = [
      { date: iso(1), sky: "sun" as const, high: 9, low: 1, rain_pct: 10 },
      { date: iso(2), sky: "cloud" as const, high: 7, low: 2, rain_pct: 30 },
      { date: iso(3), sky: "rain" as const, high: 6, low: 3, rain_pct: 70 },
    ];
    return {
      seller: "weather-feed",
      purpose: `${place} 3일 예보 1건`,
      price: cap(0.3),
      result: { weather: { place, days, advice: { clothing: "아침저녁엔 코트를 챙기세요", umbrella: true, note: `${md(3)}엔 비가 와요` } } },
      receipt: {
        title: `${place} 3일 날씨 예보`,
        kind: "weather",
        lines: days.map((d, i) => ({ label: md(i + 1), value: `${{ sun: "맑음", cloud: "흐림", rain: "비" }[d.sky]} ${d.high}° / ${d.low}° · 비 ${d.rain_pct}%` })),
        confirmation: `WX-${String(Date.now()).slice(-5)}`,
      },
    };
  }
  if (/환율|환전|달러|엔화/.test(t)) {
    const rows = [
      { name: "USD → KRW", value: "1,387.20", note: "전일 대비 +0.3%" },
      { name: "JPY 100 → KRW", value: "912.40", note: "전일 대비 −0.1%" },
      { name: "EUR → KRW", value: "1,468.90" },
    ];
    return {
      seller: "fx-desk",
      purpose: "오늘 환율표 1건",
      price: cap(0.12),
      result: { data: [{ title: `오늘 환율 · ${md(0)}`, rows, source: "fx-desk" }] },
      receipt: { title: "오늘 환율표", kind: "fx", lines: rows.map((r) => ({ label: r.name, value: r.value })), confirmation: `FX-${String(Date.now()).slice(-5)}` },
    };
  }
  if (/뉴스|기사|헤드라인/.test(t)) {
    const rows = [
      { name: "경제", value: "기준금리 동결, 연내 인하 가능성 언급" },
      { name: "기술", value: "국내 AI 반도체 수출 3개월 연속 증가" },
      { name: "사회", value: "수도권 출근길 영하권 추위 이어져" },
    ];
    return {
      seller: "news-digest",
      purpose: "오늘 주요 뉴스 요약 1건",
      price: cap(0.1),
      result: { data: [{ title: `오늘 주요 뉴스 · ${md(0)}`, rows, source: "news-digest" }] },
      receipt: { title: "오늘 주요 뉴스 요약", kind: "news", lines: rows.map((r) => ({ label: r.name, value: r.value })), confirmation: `NW-${String(Date.now()).slice(-5)}` },
    };
  }
  if (/주가|주식|시세|코스피/.test(t)) {
    const rows = [
      { name: "코스피", value: "2,612.4", note: "+0.8%" },
      { name: "코스닥", value: "742.1", note: "−0.2%" },
      { name: "삼성전자", value: "71,300", note: "+1.1%" },
    ];
    return {
      seller: "market-data",
      purpose: "오늘 시세표 1건",
      price: cap(0.15),
      result: { data: [{ title: `오늘 시세 · ${md(0)}`, rows, source: "market-data" }] },
      receipt: { title: "오늘 시세표", kind: "stock", lines: rows.map((r) => ({ label: r.name, value: r.value })), confirmation: `MK-${String(Date.now()).slice(-5)}` },
    };
  }
  if (/지도|타일/.test(t)) {
    const rows = [
      { name: "범위", value: "서울역 반경 1km", note: "줌 14~17" },
      { name: "타일", value: "128장 · PNG 256px" },
      { name: "갱신", value: md(0) },
    ];
    return {
      seller: "map-tiles",
      purpose: "지도 타일 묶음",
      price: cap(0.5),
      result: { data: [{ title: "서울역 주변 지도 타일", rows, source: "map-tiles" }] },
      receipt: { title: "서울역 주변 지도 타일", kind: "data", lines: rows.map((r) => ({ label: r.name, value: r.value })), confirmation: `MT-${String(Date.now()).slice(-5)}` },
    };
  }
  // 그 밖의 자료(상권 리포트 등)
  // 글에 값을 적었으면 판매자도 그 값으로 청구한다 (예: "커피 0.3 USDC로 사줘" → 0.30)
  const said = /(\d+(?:\.\d+)?)\s*USDC/i.exec(t)?.[1];
  const topic =
    t
      .replace(/\s*\d+(?:\.\d+)?\s*USDC\s*(로|에|으로)?/i, "")
      .replace(/\s*(사 ?와|받아 ?와|사 ?줘|구해 ?줘|찾아 ?줘|알려 ?줘)[.!]?\s*$/, "")
      .trim()
      .slice(0, 24) || "요청 자료";
  const rows = [
    { name: "요약", value: `${topic} 핵심 지표 3개를 정리했어요` },
    { name: "기간", value: `최근 30일 (${md(-30)}~${md(0)})` },
    { name: "형식", value: "표 1개 · 그래프 2개" },
  ];
  return {
    seller: "area-report",
    purpose: `${topic} 1건`,
    price: cap(said ? Number(said) : 0.1),
    result: { data: [{ title: topic, rows, source: "area-report" }] },
    receipt: { title: topic, kind: "data", lines: rows.map((r) => ({ label: r.name, value: r.value })), confirmation: `RP-${String(Date.now()).slice(-5)}` },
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
