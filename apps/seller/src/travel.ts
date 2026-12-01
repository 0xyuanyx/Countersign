import { formatAmount, parseAmount } from "@countersign/wallet-core";
import type { CatalogItem } from "./server.js";

/**
 * 데모 판매처 시뮬레이터: 항공권·숙소 에이전트가 **요청 조건(날짜·도시·회의 장소)으로 후보를 만든다**.
 * 실제 항공사·호텔 데이터가 아니다 (README: NOT-CLAIMED). 결제·검증만 진짜다.
 *
 * - 취급 범위: 서울 출발 ↔ 도쿄·오사카·홍콩 왕복, 오늘부터 1년 안의 날짜. 숙소는 도쿄·오사카·홍콩.
 *   범위 밖이면 주문을 만들기 전에 거절한다 (검색 수수료도 받지 않는다).
 * - 같은 조건이면 늘 같은 결과다 (무작위 없음).
 * - HSK Air·HSK Hotel(스폰서 이름을 빌린 견본 브랜드)은 보통 출장 조건(오전 출발·저녁 귀국, 회의 장소 근처, 적당한 예산)에서
 *   가성비·최선이 되게 시간표·가격·지점을 맞춰 두었다. 조건을 바꾸면 다른 후보가 이긴다 (travel.test.ts).
 * - 숙소 거리는 회의 장소 좌표와 숙소 좌표로 계산한다. 장소 좌표는 에이전트가 near_lat/near_lon으로 주거나 아래 장소 표에서 찾는다.
 */

// ─── 날짜 ─────────────────────────────────────────────────────────────────────

/** KST 오늘 (YYYY-MM-DD) */
export function todayKst(nowMs = Date.now()): string {
  return new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
}
const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => ymd(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const validIso = (iso: string) => !Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) && ymd(new Date(`${iso}T00:00:00Z`)) === iso;

/** "2026-12-14"·"20261214"·"12/14"·"12-14"·"12월 14일" → YYYY-MM-DD. 연도가 없으면 오늘 이후 가장 가까운 날 */
export function parseDate(v: unknown, today: string): string | undefined {
  const s = String(v ?? "").trim();
  let m = /^(\d{4})[-./]?(\d{1,2})[-./]?(\d{1,2})$/.exec(s);
  if (m) {
    const iso = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
    return validIso(iso) ? iso : undefined;
  }
  m = /^(\d{1,2})\s*(?:[-/.]|월)\s*(\d{1,2})\s*일?$/.exec(s);
  if (!m) return undefined;
  const y = Number(today.slice(0, 4));
  for (const year of [y, y + 1]) {
    const iso = `${year}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
    if (validIso(iso) && iso >= today) return iso;
  }
  return undefined;
}
const mmdd = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
const compact = (iso: string) => iso.replaceAll("-", "");
const fromCompact = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

/** 날짜 범위 확인: 오늘부터 365일 안 */
function dateProblem(iso: string, today: string, what: string): string | undefined {
  if (iso < today) return `${what} ${iso}: 이미 지난 날짜`;
  if (daysBetween(today, iso) > 365) return `${what} ${iso}: 1년 넘게 남아 아직 판매하지 않음`;
  return undefined;
}

// ─── 도시·공항 ────────────────────────────────────────────────────────────────

export type City = "SEL" | "TYO" | "OSA" | "HKG";
const CITY_KO: Record<City, string> = { SEL: "서울", TYO: "도쿄", OSA: "오사카", HKG: "홍콩" };
const CITY_ALIASES: Record<City, string[]> = {
  SEL: ["서울", "seoul", "sel", "icn", "gmp", "인천", "김포"],
  TYO: ["도쿄", "동경", "tokyo", "tyo", "hnd", "nrt", "하네다", "나리타"],
  OSA: ["오사카", "osaka", "osa", "kix", "간사이", "kansai", "umeda", "우메다"],
  HKG: ["홍콩", "hong kong", "hongkong", "hkg", "hk"],
};
export function parseCity(v: unknown): City | undefined {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return undefined;
  for (const [city, names] of Object.entries(CITY_ALIASES) as [City, string[]][]) {
    if (names.some((n) => s === n || s.startsWith(`${n} `) || s.startsWith(`${n},`) || s.includes(n) && n.length >= 2 && /[가-힣]/.test(n))) return city;
  }
  return undefined;
}
const AIRPORT_KO: Record<string, string> = { ICN: "인천", GMP: "김포", HND: "하네다", NRT: "나리타", KIX: "간사이", HKG: "홍콩" };
const ap = (code: string) => AIRPORT_KO[code] ?? code;
export const COVERAGE = {
  flights: "서울 출발 ↔ 도쿄·오사카·홍콩 왕복 (오늘부터 1년 안)",
  hotels: "도쿄·오사카·홍콩 (회의 장소 3km 안에 취급 숙소가 있을 때)",
} as const;

// ─── 항공 ─────────────────────────────────────────────────────────────────────

type Leg = { depart: string; arrive: string; from: string; to: string };
interface FlightTemplate {
  code: string;
  carrier: string;
  dest: Exclude<City, "SEL">;
  price: string;
  out: Leg;
  back: Leg;
  bag: boolean;
  note: string;
}
const T = (code: string, carrier: string, dest: FlightTemplate["dest"], price: string, out: Leg, back: Leg, bag: boolean, note: string): FlightTemplate => ({
  code,
  carrier,
  dest,
  price,
  out,
  back,
  bag,
  note,
});

/**
 * 노선마다 6편. 보통 출장 조건(09:00 이후 출발, 19:00까지 서울 도착)에 맞는 편 중 HSK Air가 가장 싸다.
 * 시간 조건을 풀면 더 싼 저가 편이, 늦은 귀국을 허락하면 Sample Air가 이길 수 있다.
 */
export const FLIGHT_TEMPLATES: FlightTemplate[] = [
  // 서울 ↔ 도쿄
  T("HK701", "HSK Air", "TYO", "0.42", { depart: "10:25", arrive: "12:45", from: "GMP", to: "HND" }, { depart: "16:10", arrive: "18:35", from: "HND", to: "GMP" }, true, "김포↔하네다, 위탁 수하물 1개 포함"),
  T("SK305", "Sakura Air", "TYO", "0.55", { depart: "10:50", arrive: "13:10", from: "GMP", to: "HND" }, { depart: "15:40", arrive: "18:10", from: "HND", to: "GMP" }, true, "김포↔하네다, 수하물 포함"),
  T("PS011", "Premium Sky", "TYO", "0.78", { depart: "11:00", arrive: "13:20", from: "GMP", to: "HND" }, { depart: "15:30", arrive: "17:55", from: "HND", to: "GMP" }, true, "김포↔하네다, 비즈니스 좌석"),
  T("SA203", "Sample Air", "TYO", "0.40", { depart: "09:30", arrive: "11:55", from: "ICN", to: "NRT" }, { depart: "17:00", arrive: "19:25", from: "NRT", to: "ICN" }, true, "인천↔나리타"),
  T("DJ201", "Demo Jet", "TYO", "0.30", { depart: "08:10", arrive: "10:35", from: "ICN", to: "NRT" }, { depart: "15:00", arrive: "17:40", from: "NRT", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
  T("BW301", "Budget Wings", "TYO", "0.33", { depart: "11:40", arrive: "14:05", from: "ICN", to: "NRT" }, { depart: "19:20", arrive: "21:45", from: "NRT", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
  // 서울 ↔ 오사카
  T("HK721", "HSK Air", "OSA", "0.36", { depart: "10:10", arrive: "11:55", from: "GMP", to: "KIX" }, { depart: "16:30", arrive: "18:15", from: "KIX", to: "GMP" }, true, "김포↔간사이, 위탁 수하물 1개 포함"),
  T("SK325", "Sakura Air", "OSA", "0.47", { depart: "10:40", arrive: "12:30", from: "ICN", to: "KIX" }, { depart: "15:50", arrive: "17:45", from: "KIX", to: "ICN" }, true, "인천↔간사이, 수하물 포함"),
  T("PS031", "Premium Sky", "OSA", "0.69", { depart: "11:15", arrive: "12:55", from: "GMP", to: "KIX" }, { depart: "15:20", arrive: "17:05", from: "KIX", to: "GMP" }, true, "김포↔간사이, 비즈니스 좌석"),
  T("SA223", "Sample Air", "OSA", "0.35", { depart: "09:20", arrive: "11:05", from: "ICN", to: "KIX" }, { depart: "17:40", arrive: "19:30", from: "KIX", to: "ICN" }, true, "인천↔간사이"),
  T("DJ221", "Demo Jet", "OSA", "0.26", { depart: "07:50", arrive: "09:35", from: "ICN", to: "KIX" }, { depart: "14:30", arrive: "16:20", from: "KIX", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
  T("BW321", "Budget Wings", "OSA", "0.29", { depart: "12:00", arrive: "13:50", from: "ICN", to: "KIX" }, { depart: "19:10", arrive: "21:00", from: "KIX", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
  // 서울 ↔ 홍콩 (현지 시각, 홍콩은 서울보다 1시간 늦다)
  T("HK731", "HSK Air", "HKG", "0.58", { depart: "10:00", arrive: "12:50", from: "ICN", to: "HKG" }, { depart: "14:20", arrive: "18:50", from: "HKG", to: "ICN" }, true, "인천↔홍콩, 위탁 수하물 1개 포함"),
  T("HB411", "Harbour Air", "HKG", "0.71", { depart: "10:35", arrive: "13:20", from: "ICN", to: "HKG" }, { depart: "13:55", arrive: "18:30", from: "HKG", to: "ICN" }, true, "인천↔홍콩, 수하물 포함"),
  T("PS051", "Premium Sky", "HKG", "0.95", { depart: "11:00", arrive: "13:45", from: "ICN", to: "HKG" }, { depart: "13:30", arrive: "18:10", from: "HKG", to: "ICN" }, true, "인천↔홍콩, 비즈니스 좌석"),
  T("SA243", "Sample Air", "HKG", "0.55", { depart: "09:15", arrive: "12:05", from: "ICN", to: "HKG" }, { depart: "15:30", arrive: "20:05", from: "HKG", to: "ICN" }, true, "인천↔홍콩"),
  T("DJ241", "Demo Jet", "HKG", "0.42", { depart: "07:40", arrive: "10:30", from: "ICN", to: "HKG" }, { depart: "13:00", arrive: "17:35", from: "HKG", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
  T("BW341", "Budget Wings", "HKG", "0.47", { depart: "12:30", arrive: "15:20", from: "ICN", to: "HKG" }, { depart: "16:40", arrive: "21:10", from: "HKG", to: "ICN" }, false, "저가, 위탁 수하물 없음"),
];

/** 예약 상품 번호: fl-<편명>-<가는 날>-<오는 날>. 가격·시간은 편명에서, 날짜는 번호에서 나온다 */
export function flightSku(code: string, out: string, back: string) {
  return `fl-${code}-${compact(out)}-${compact(back)}`;
}
export function flightItem(t: FlightTemplate, out: string, back: string): CatalogItem {
  return {
    sku: flightSku(t.code, out, back),
    name: `${t.carrier} ${t.code} 왕복 (${mmdd(out)}~${mmdd(back)})`,
    price: t.price,
    details: { kind: "flight", carrier: t.carrier, flight_no: t.code, outbound: { date: out, ...t.out }, return: { date: back, ...t.back }, checked_bag: t.bag, note: t.note },
  };
}
export function parseFlightSku(sku: string): CatalogItem | undefined {
  const m = /^fl-([A-Z]{2}\d{3})-(\d{8})-(\d{8})$/.exec(sku);
  if (!m) return undefined;
  const t = FLIGHT_TEMPLATES.find((f) => f.code === m[1]);
  const out = fromCompact(m[2]!), back = fromCompact(m[3]!);
  if (!t || !validIso(out) || !validIso(back) || back < out) return undefined;
  return flightItem(t, out, back);
}

export interface FlightConditions {
  from?: string;
  to?: string;
  depart_date?: string;
  return_date?: string;
  depart_after?: string;
  arrive_by?: string;
  need_checked_bag?: boolean;
  max_price?: string;
}
export interface NormalFlight {
  from: City;
  to: Exclude<City, "SEL">;
  depart_date: string;
  return_date: string;
  depart_after?: string;
  arrive_by?: string;
  need_checked_bag?: true;
  max_price?: string;
}

/** "9:00"·"09:00"·"9" → 분 */
function minutes(v: unknown): number | undefined {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(v ?? "").trim());
  if (!m) return undefined;
  const h = Number(m[1]), mm = Number(m[2] ?? 0);
  return h < 24 && mm < 60 ? h * 60 + mm : undefined;
}
const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const bool = (v: unknown) => v === true || v === "true" || v === 1 || v === "1";
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : undefined);
const priceText = (v: unknown) => (typeof v === "number" ? String(v) : typeof v === "string" && /^\d+(\.\d{1,6})?$/.test(v.trim()) ? v.trim() : undefined);
const pick = (r: Record<string, unknown>, ...keys: string[]) => keys.map((k) => r[k]).find((v) => v !== undefined && v !== "");

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * 에이전트가 보낸 항공 조건을 정리하고 취급 범위를 확인한다. 범위 밖이면 이유 (주문 전 거절에 쓴다).
 * 같은 뜻이면 형식이 조금 달라도 같은 결과 (date/depart_date, destination/to, "12/14" 등).
 */
export function checkFlightConditions(raw: unknown, today: string): Checked<NormalFlight> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const fromRaw = pick(r, "from", "origin");
  const from = fromRaw === undefined ? "SEL" : parseCity(fromRaw);
  const toRaw = pick(r, "to", "destination", "dest");
  const to = parseCity(toRaw);
  if (from !== "SEL") return { ok: false, error: `출발지 '${String(fromRaw)}': 취급하지 않음. 취급 범위: ${COVERAGE.flights}` };
  if (!toRaw) return { ok: false, error: `conditions.to(도착 도시)가 필요함. 취급 범위: ${COVERAGE.flights}` };
  if (!to || to === "SEL") return { ok: false, error: `도착지 '${String(toRaw)}': 취급하지 않음. 취급 범위: ${COVERAGE.flights}` };
  const dRaw = pick(r, "depart_date", "date", "outbound_date", "departure_date");
  const bRaw = pick(r, "return_date", "back_date", "inbound_date");
  if (dRaw === undefined || bRaw === undefined) return { ok: false, error: "conditions.depart_date와 return_date(YYYY-MM-DD)가 필요함 (왕복만 취급)" };
  const depart = parseDate(dRaw, today), back = parseDate(bRaw, today);
  if (!depart) return { ok: false, error: `가는 날 '${String(dRaw)}'을(를) 읽을 수 없음 (YYYY-MM-DD)` };
  if (!back) return { ok: false, error: `오는 날 '${String(bRaw)}'을(를) 읽을 수 없음 (YYYY-MM-DD)` };
  const p = dateProblem(depart, today, "가는 날") ?? dateProblem(back, today, "오는 날");
  if (p) return { ok: false, error: p };
  if (back < depart) return { ok: false, error: "오는 날이 가는 날보다 앞섬" };
  if (daysBetween(depart, back) > 30) return { ok: false, error: "왕복 일정은 30일 안만 취급" };
  const da = minutes(r.depart_after), ab = minutes(r.arrive_by), mp = priceText(r.max_price);
  return {
    ok: true,
    value: {
      from,
      to,
      depart_date: depart,
      return_date: back,
      ...(da !== undefined && { depart_after: hhmm(da) }),
      ...(ab !== undefined && { arrive_by: hhmm(ab) }),
      ...(bool(r.need_checked_bag) && { need_checked_bag: true as const }),
      ...(mp && { max_price: mp }),
    },
  };
}

type Fact = { label: string; value: string };
/** 1040m → "1.04km" (반올림 때문에 "1.0km라 1.0km 이내에 안 맞음"처럼 보이지 않게) */
const meters = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2).replace(/\.?0+$/, "")}km` : `${m}m`);
const priceOk = (price: string, max?: string) => {
  try {
    return !max || parseAmount(price) <= parseAmount(max);
  } catch {
    return true;
  }
};

/** "HK701 · 12/14 10:25 김포 → 12:45 하네다" (주인 앱이 이 모양으로 항공권 확인서를 그린다) */
export function flightFacts(i: CatalogItem): Fact[] {
  const d = i.details as { flight_no: string; outbound: Leg & { date: string }; return: Leg & { date: string }; checked_bag: boolean };
  return [
    { label: "가는 편", value: `${d.flight_no} · ${mmdd(d.outbound.date)} ${d.outbound.depart} ${ap(d.outbound.from)} → ${d.outbound.arrive} ${ap(d.outbound.to)}` },
    { label: "오는 편", value: `${d.flight_no} · ${mmdd(d.return.date)} ${d.return.depart} ${ap(d.return.from)} → ${d.return.arrive} ${ap(d.return.to)}` },
    { label: "수하물", value: d.checked_bag ? "위탁 1개 포함" : "기내만" },
    { label: "가격", value: `${i.price} USDC` },
  ];
}

function flightRow(i: CatalogItem) {
  const d = i.details as { carrier: string; flight_no: string; outbound: Leg; return: Leg; checked_bag: boolean };
  return { sku: i.sku, name: `${d.carrier} ${d.flight_no}`, price: i.price, detail: `${d.outbound.depart} 출발 · ${d.return.arrive} ${ap(d.return.to)} 도착`, facts: flightFacts(i), d };
}

export function compareFlights(c: NormalFlight) {
  const criteria = [
    `${CITY_KO[c.from]} ↔ ${CITY_KO[c.to]} ${mmdd(c.depart_date)}~${mmdd(c.return_date)} 왕복`,
    ...(c.depart_after ? [`가는 편 ${c.depart_after} 이후 출발`] : []),
    ...(c.arrive_by ? [`오는 편 ${c.arrive_by}까지 도착`] : []),
    ...(c.need_checked_bag ? ["위탁 수하물"] : []),
    ...(c.max_price ? [`${c.max_price} USDC 이하`] : []),
    "조건 안에서 가장 싼 편",
  ];
  const items = FLIGHT_TEMPLATES.filter((t) => t.dest === c.to).map((t) => flightItem(t, c.depart_date, c.return_date));
  const rows = items.map(flightRow).map((r) => {
    const why =
      c.depart_after && r.d.outbound.depart < c.depart_after
        ? `가는 편이 ${r.d.outbound.depart} 출발이라 ${c.depart_after} 이후 조건에 안 맞음`
        : c.arrive_by && r.d.return.arrive > c.arrive_by
          ? `오는 편이 ${r.d.return.arrive} 도착이라 ${c.arrive_by}까지 조건에 안 맞음`
          : c.need_checked_bag && !r.d.checked_bag
            ? "위탁 수하물이 없음"
            : !priceOk(r.price, c.max_price)
              ? `${r.price} USDC로 예산 ${c.max_price} USDC를 넘음`
              : undefined;
    return { ...r, why };
  });
  return finish(
    "flight",
    "항공권",
    criteria,
    rows,
    (a, b) => (parseAmount(a.price) < parseAmount(b.price) ? -1 : parseAmount(a.price) > parseAmount(b.price) ? 1 : 0),
    (best, r) => `조건에 맞지만 ${best.name}(${best.price})보다 ${formatAmount(parseAmount(r.price) - parseAmount(best.price))} USDC 비쌈`,
  );
}

// ─── 숙소 ─────────────────────────────────────────────────────────────────────

type LatLon = { lat: number; lon: number };
const R = 6_371_000;
/** 두 좌표 사이 거리(m), 10m 단위 */
export function distanceM(a: LatLon, b: LatLon): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round((2 * R * Math.asin(Math.sqrt(h))) / 10) * 10;
}
/** 중심에서 거리(m)·방위(도)만큼 옮긴 좌표 (숙소 위치를 정할 때만) */
function offset(c: LatLon, m: number, bearing: number): LatLon {
  const b = (bearing * Math.PI) / 180;
  return { lat: c.lat + (m * Math.cos(b)) / 111_320, lon: c.lon + (m * Math.sin(b)) / (111_320 * Math.cos((c.lat * Math.PI) / 180)) };
}

type HotelCity = Exclude<City, "SEL">;
interface District {
  id: string;
  city: HotelCity;
  name: string;
  center: LatLon;
}
/** 숙소가 모여 있는 지역 (좌표는 공개 지도 기준 대략값) */
const DISTRICTS: District[] = [
  { id: "shinjuku", city: "TYO", name: "Shinjuku", center: { lat: 35.6905, lon: 139.6935 } },
  { id: "shibuya", city: "TYO", name: "Shibuya", center: { lat: 35.6590, lon: 139.7010 } },
  { id: "marunouchi", city: "TYO", name: "Marunouchi", center: { lat: 35.6820, lon: 139.7650 } },
  { id: "ginza", city: "TYO", name: "Ginza", center: { lat: 35.6710, lon: 139.7640 } },
  { id: "roppongi", city: "TYO", name: "Roppongi", center: { lat: 35.6612, lon: 139.7298 } },
  { id: "shinagawa", city: "TYO", name: "Shinagawa", center: { lat: 35.6290, lon: 139.7400 } },
  { id: "ikebukuro", city: "TYO", name: "Ikebukuro", center: { lat: 35.7300, lon: 139.7110 } },
  { id: "ariake", city: "TYO", name: "Ariake", center: { lat: 35.6320, lon: 139.7910 } },
  { id: "umeda", city: "OSA", name: "Umeda", center: { lat: 34.7040, lon: 135.4950 } },
  { id: "honmachi", city: "OSA", name: "Honmachi", center: { lat: 34.6830, lon: 135.5000 } },
  { id: "namba", city: "OSA", name: "Namba", center: { lat: 34.6660, lon: 135.5010 } },
  { id: "nakanoshima", city: "OSA", name: "Nakanoshima", center: { lat: 34.6920, lon: 135.4900 } },
  { id: "central", city: "HKG", name: "Central", center: { lat: 22.2820, lon: 114.1580 } },
  { id: "admiralty", city: "HKG", name: "Admiralty", center: { lat: 22.2790, lon: 114.1650 } },
  { id: "wanchai", city: "HKG", name: "Wan Chai", center: { lat: 22.2815, lon: 114.1728 } },
  { id: "causeway", city: "HKG", name: "Causeway Bay", center: { lat: 22.2800, lon: 114.1840 } },
  { id: "tst", city: "HKG", name: "Tsim Sha Tsui", center: { lat: 22.2980, lon: 114.1720 } },
  { id: "westkowloon", city: "HKG", name: "West Kowloon", center: { lat: 22.3040, lon: 114.1610 } },
];
/** 도시별 1박 기준 가격 (USDC) */
const CITY_BASE: Record<HotelCity, number> = { TYO: 0.38, OSA: 0.3, HKG: 0.48 };

/** 지역마다 같은 모양의 숙소 5곳. HSK Hotel이 지역 중심에 가장 가깝다 */
const HOTEL_TYPES = [
  { type: "hsk", label: (n: string) => `HSK Hotel ${n}`, m: 120, bearing: 45, mul: 1.0, rating: 4.6, breakfast: true, note: "조식 포함, 비즈니스 센터" },
  { type: "grand", label: (n: string) => `${n} Grand`, m: 380, bearing: 300, mul: 1.9, rating: 4.7, breakfast: true, note: "고급" },
  { type: "station", label: (n: string) => `${n} Station Hotel`, m: 560, bearing: 200, mul: 1.2, rating: 4.1, breakfast: false, note: "역 바로 앞" },
  { type: "inn", label: (n: string) => `${n} Inn`, m: 1150, bearing: 120, mul: 0.8, rating: 3.9, breakfast: false, note: "작은 객실" },
  { type: "budget", label: (n: string) => `${n} Budget Stay`, m: 1600, bearing: 250, mul: 0.5, rating: 3.5, breakfast: false, note: "공용 욕실" },
] as const;

interface Hotel {
  id: string;
  name: string;
  district: District;
  pos: LatLon;
  /** 1박 가격 */
  price: string;
  rating: number;
  breakfast: boolean;
  note: string;
}
const round2 = (x: number) => (Math.round(x * 100) / 100).toFixed(2);
export const HOTELS: Hotel[] = DISTRICTS.flatMap((d) =>
  HOTEL_TYPES.map((h) => ({
    id: `${d.id}-${h.type}`,
    name: h.label(d.name),
    district: d,
    pos: offset(d.center, h.m, h.bearing),
    price: round2(CITY_BASE[d.city] * h.mul),
    rating: h.rating,
    breakfast: h.breakfast,
    note: h.note,
  })),
);

/** 장소 표: 에이전트가 좌표를 주지 않을 때만 쓴다 (대략값). 이름은 소문자·공백 무시로 찾는다 */
const VENUES: { names: string[]; city: HotelCity; pos: LatLon; label: string }[] = [
  { label: "Shinjuku Sample Tower", city: "TYO", pos: { lat: 35.6896, lon: 139.6921 }, names: ["shinjuku sample tower", "신주쿠 sample tower", "sample tower", "신주쿠 샘플 타워"] },
  { label: "신주쿠역", city: "TYO", pos: { lat: 35.6896, lon: 139.7006 }, names: ["신주쿠역", "shinjuku station", "신주쿠", "shinjuku"] },
  { label: "도쿄도청", city: "TYO", pos: { lat: 35.6895, lon: 139.6917 }, names: ["도쿄도청", "tokyo metropolitan government building", "도청"] },
  { label: "시부야 스크램블 스퀘어", city: "TYO", pos: { lat: 35.6585, lon: 139.7023 }, names: ["시부야 스크램블 스퀘어", "shibuya scramble square", "스크램블 스퀘어"] },
  { label: "시부야역", city: "TYO", pos: { lat: 35.6580, lon: 139.7016 }, names: ["시부야역", "shibuya station", "시부야", "shibuya"] },
  { label: "도쿄역", city: "TYO", pos: { lat: 35.6812, lon: 139.7671 }, names: ["도쿄역", "tokyo station", "마루노우치", "marunouchi"] },
  { label: "긴자", city: "TYO", pos: { lat: 35.6717, lon: 139.765 }, names: ["긴자", "ginza"] },
  { label: "롯폰기 힐즈", city: "TYO", pos: { lat: 35.6604, lon: 139.7292 }, names: ["롯폰기 힐즈", "roppongi hills", "롯폰기", "roppongi"] },
  { label: "도쿄 미드타운", city: "TYO", pos: { lat: 35.6655, lon: 139.731 }, names: ["도쿄 미드타운", "tokyo midtown"] },
  { label: "시나가와역", city: "TYO", pos: { lat: 35.6285, lon: 139.7387 }, names: ["시나가와역", "shinagawa station", "시나가와", "shinagawa"] },
  { label: "이케부쿠로역", city: "TYO", pos: { lat: 35.7295, lon: 139.7109 }, names: ["이케부쿠로역", "ikebukuro station", "이케부쿠로", "ikebukuro"] },
  { label: "도쿄 빅사이트", city: "TYO", pos: { lat: 35.6298, lon: 139.7942 }, names: ["도쿄 빅사이트", "tokyo big sight", "빅사이트", "big sight", "아리아케", "ariake"] },
  { label: "그랜드 프런트 오사카", city: "OSA", pos: { lat: 34.7046, lon: 135.4949 }, names: ["그랜드 프런트 오사카", "그랑프런트 오사카", "grand front osaka", "그랜드 프런트", "그랑프런트"] },
  { label: "오사카역(우메다)", city: "OSA", pos: { lat: 34.7025, lon: 135.4959 }, names: ["오사카역", "osaka station", "우메다", "umeda"] },
  { label: "혼마치", city: "OSA", pos: { lat: 34.6826, lon: 135.5003 }, names: ["혼마치", "honmachi"] },
  { label: "난바", city: "OSA", pos: { lat: 34.6665, lon: 135.5013 }, names: ["난바", "namba", "도톤보리", "dotonbori"] },
  { label: "나카노시마", city: "OSA", pos: { lat: 34.6930, lon: 135.4920 }, names: ["나카노시마", "nakanoshima"] },
  { label: "홍콩 컨벤션 센터", city: "HKG", pos: { lat: 22.283, lon: 114.173 }, names: ["홍콩 컨벤션 센터", "홍콩 컨벤션센터", "hong kong convention and exhibition centre", "hkcec", "convention centre", "컨벤션 센터", "완차이", "wan chai"] },
  { label: "IFC(센트럴)", city: "HKG", pos: { lat: 22.285, lon: 114.159 }, names: ["ifc", "international finance centre", "센트럴", "central"] },
  { label: "애드미럴티", city: "HKG", pos: { lat: 22.279, lon: 114.165 }, names: ["애드미럴티", "admiralty"] },
  { label: "코즈웨이 베이", city: "HKG", pos: { lat: 22.2803, lon: 114.185 }, names: ["코즈웨이 베이", "코즈웨이베이", "causeway bay"] },
  { label: "침사추이", city: "HKG", pos: { lat: 22.2975, lon: 114.1722 }, names: ["침사추이", "tsim sha tsui", "tst"] },
  { label: "ICC(서구룡)", city: "HKG", pos: { lat: 22.3033, lon: 114.16 }, names: ["icc", "international commerce centre", "서구룡", "west kowloon", "구룡역", "kowloon station"] },
];
const norm = (s: string) => s.toLowerCase().replace(/[\s·,()'"-]/g, "");
function findVenue(name: string) {
  const n = norm(name);
  if (!n) return undefined;
  // 긴 이름부터 (예: "시부야 스크램블 스퀘어"가 "시부야"보다 먼저)
  const all = VENUES.flatMap((v) => v.names.map((alias) => ({ v, alias: norm(alias) }))).sort((a, b) => b.alias.length - a.alias.length);
  return (all.find((x) => x.alias === n) ?? all.find((x) => x.alias.length >= 2 && n.includes(x.alias)))?.v;
}
const CITY_CENTER: Record<HotelCity, LatLon> = { TYO: { lat: 35.68, lon: 139.74 }, OSA: { lat: 34.69, lon: 135.5 }, HKG: { lat: 22.29, lon: 114.17 } };
function cityOf(p: LatLon): HotelCity | undefined {
  return (Object.entries(CITY_CENTER) as [HotelCity, LatLon][]).find(([, c]) => distanceM(c, p) <= 30_000)?.[0];
}

export interface HotelConditions {
  near?: string;
  near_lat?: number;
  near_lon?: number;
  check_in?: string;
  nights?: number;
  max_distance_m?: number;
  max_price?: string;
  sort?: "distance" | "price" | "rating";
}
export interface NormalHotel {
  near: string;
  venue: LatLon;
  city: HotelCity;
  check_in: string;
  nights: number;
  max_distance_m: number;
  max_price?: string;
  sort: "distance" | "price" | "rating";
}

/** 숙소 조건 정리 + 취급 범위 확인 (회의 장소 좌표·도시·날짜) */
export function checkHotelConditions(raw: unknown, today: string): Checked<NormalHotel> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const near = String(pick(r, "near", "venue", "place", "location") ?? "").slice(0, 80);
  const lat = num(pick(r, "near_lat", "lat", "latitude")), lon = num(pick(r, "near_lon", "lon", "lng", "longitude"));
  let venue: LatLon | undefined;
  let label = near;
  if (lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) venue = { lat, lon };
  else if (near) {
    const v = findVenue(near);
    if (v) {
      venue = v.pos;
      label = near || v.label;
    }
  }
  if (!venue) {
    return {
      ok: false,
      error: near
        ? `회의 장소 '${near}': 위치를 모름. conditions.near_lat·near_lon(위도·경도)을 같이 보내 주세요. 취급 지역: ${COVERAGE.hotels}`
        : `conditions.near(회의 장소)와 가능하면 near_lat·near_lon이 필요함. 취급 지역: ${COVERAGE.hotels}`,
    };
  }
  const city = cityOf(venue);
  if (!city) return { ok: false, error: `'${label || `${venue.lat},${venue.lon}`}' 근처는 취급 지역이 아님. 취급 지역: ${COVERAGE.hotels}` };
  const nearest = Math.min(...HOTELS.filter((h) => h.district.city === city).map((h) => distanceM(venue!, h.pos)));
  if (nearest > 3000) return { ok: false, error: `'${label}'에서 3km 안에 취급 숙소가 없음. 취급 지역: ${COVERAGE.hotels}` };
  const ciRaw = pick(r, "check_in", "date", "checkin");
  if (ciRaw === undefined) return { ok: false, error: "conditions.check_in(YYYY-MM-DD)이 필요함" };
  const ci = parseDate(ciRaw, today);
  if (!ci) return { ok: false, error: `체크인 '${String(ciRaw)}'을(를) 읽을 수 없음 (YYYY-MM-DD)` };
  const p = dateProblem(ci, today, "체크인");
  if (p) return { ok: false, error: p };
  const coRaw = pick(r, "check_out", "checkout");
  const co = coRaw === undefined ? undefined : parseDate(coRaw, today);
  if (coRaw !== undefined && !co) return { ok: false, error: `체크아웃 '${String(coRaw)}'을(를) 읽을 수 없음 (YYYY-MM-DD)` };
  const nights = co ? daysBetween(ci, co) : (num(r.nights) ?? 1);
  if (!Number.isInteger(nights) || nights < 1 || nights > 14) return { ok: false, error: "숙박은 1~14박만 취급" };
  const md = num(r.max_distance_m), mp = priceText(r.max_price);
  const sort = r.sort === "price" || r.sort === "rating" || r.sort === "distance" ? r.sort : "distance";
  return {
    ok: true,
    value: { near: label, venue, city, check_in: ci, nights, max_distance_m: md !== undefined && md > 0 ? md : 1000, ...(mp && { max_price: mp }), sort },
  };
}

/** 예약 상품 번호: ht-<숙소>-<체크인>-<박> */
export function hotelSku(id: string, checkIn: string, nights: number) {
  return `ht-${id}-${compact(checkIn)}-${nights}`;
}
const totalPrice = (h: Hotel, nights: number) => formatAmount(parseAmount(h.price) * BigInt(nights));
export function hotelItem(h: Hotel, checkIn: string, nights: number): CatalogItem {
  return {
    sku: hotelSku(h.id, checkIn, nights),
    name: `${h.name} ${nights}박 (${mmdd(checkIn)} 체크인)`,
    price: totalPrice(h, nights),
    details: {
      kind: "hotel",
      hotel: h.name,
      area: `${h.district.name}, ${CITY_KO[h.district.city]}`,
      check_in: checkIn,
      check_out: addDays(checkIn, nights),
      nights,
      price_per_night: h.price,
      rating: h.rating,
      breakfast: h.breakfast,
      note: h.note,
    },
  };
}
export function parseHotelSku(sku: string): CatalogItem | undefined {
  const m = /^ht-([a-z]+-[a-z]+)-(\d{8})-(\d{1,2})$/.exec(sku);
  if (!m) return undefined;
  const h = HOTELS.find((x) => x.id === m[1]);
  const ci = fromCompact(m[2]!), n = Number(m[3]);
  if (!h || !validIso(ci) || n < 1 || n > 14) return undefined;
  return hotelItem(h, ci, n);
}

/** 확인서 줄: 체크인·체크아웃·위치·평점·조식 */
export function hotelReceiptLines(i: CatalogItem): Fact[] {
  const d = i.details as { area: string; check_in: string; check_out: string; nights: number; rating: number; breakfast: boolean };
  return [
    { label: "체크인", value: `${mmdd(d.check_in)} 15:00` },
    { label: "체크아웃", value: `${mmdd(d.check_out)} 11:00` },
    { label: "숙박", value: `${d.nights}박` },
    { label: "위치", value: d.area },
    { label: "평점", value: String(d.rating) },
    { label: "조식", value: d.breakfast ? "포함" : "없음" },
  ];
}

export function compareHotels(c: NormalHotel) {
  const criteria = [
    `${c.near}에서 ${meters(c.max_distance_m)} 이내`,
    `${mmdd(c.check_in)} 체크인 ${c.nights}박`,
    ...(c.max_price ? [`${c.max_price} USDC 이하`] : []),
    c.sort === "price" ? "가장 싼 곳" : c.sort === "rating" ? "평점이 가장 높은 곳" : "가장 가까운 곳",
  ];
  // 회의 장소에서 가까운 숙소 6곳을 후보로 (같은 도시)
  const near6 = HOTELS.filter((h) => h.district.city === c.city)
    .map((h) => ({ h, dist: distanceM(c.venue, h.pos) }))
    .sort((a, b) => a.dist - b.dist || a.h.id.localeCompare(b.h.id))
    .slice(0, 6);
  const rows = near6.map(({ h, dist }) => {
    const item = hotelItem(h, c.check_in, c.nights);
    const facts: Fact[] = [
      { label: "회의 장소까지", value: meters(dist) },
      { label: "평점", value: String(h.rating) },
      { label: "조식", value: h.breakfast ? "포함" : "없음" },
      { label: "가격", value: `${item.price} USDC (${c.nights}박)` },
    ];
    const why =
      dist > c.max_distance_m
        ? `회의 장소에서 ${meters(dist)}라 ${meters(c.max_distance_m)} 이내 조건에 안 맞음`
        : !priceOk(item.price, c.max_price)
          ? `${item.price} USDC로 예산 ${c.max_price} USDC를 넘음`
          : undefined;
    return { sku: item.sku, name: h.name, price: item.price, detail: `${meters(dist)} · 평점 ${h.rating}`, facts, why, d: { dist, rating: h.rating } };
  });
  type Row = (typeof rows)[number];
  const byPrice = (a: Row, b: Row) => (parseAmount(a.price) < parseAmount(b.price) ? -1 : parseAmount(a.price) > parseAmount(b.price) ? 1 : a.d.dist - b.d.dist);
  const cmp = c.sort === "price" ? byPrice : c.sort === "rating" ? (a: Row, b: Row) => b.d.rating - a.d.rating || a.d.dist - b.d.dist : (a: Row, b: Row) => a.d.dist - b.d.dist;
  return finish("hotel", "숙소", criteria, rows, cmp, (best, r) =>
    c.sort === "price"
      ? `조건에 맞지만 ${best.name}보다 비쌈 (${r.price} USDC)`
      : c.sort === "rating"
        ? `조건에 맞지만 평점이 ${r.d.rating}로 ${best.name}(${best.d.rating})보다 낮음`
        : `조건에 맞지만 ${best.name}(${meters(best.d.dist)})보다 멂 (${meters(r.d.dist)})`,
  );
}

// ─── 비교 결과 모양 (주인 앱 결과 카드 task.result.picks[]) ─────────────────────

function finish<R extends { sku: string; name: string; price: string; detail: string; facts: Fact[]; why?: string | undefined }>(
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
    /** 예약은 recommended.sku(또는 candidates의 다른 sku)로 주문한다 */
    pick: best
      ? { kind, label, total: rows.length, criteria, chosen: { name: best.name, detail: best.detail, price: best.price, facts: best.facts }, others }
      : null,
    ...(!best && { note: "조건에 맞는 후보가 없음. 조건(시간·거리·예산)을 풀어서 다시 검색하거나 주인에게 알려 주세요" }),
  };
}

export const FLIGHT_CONDITION_EXAMPLE = { from: "서울", to: "도쿄", depart_date: "2026-12-07", return_date: "2026-12-08", depart_after: "09:00", arrive_by: "19:00", max_price: "0.50" };
export const HOTEL_CONDITION_EXAMPLE = { near: "Shinjuku Sample Tower", near_lat: 35.6896, near_lon: 139.6921, check_in: "2026-12-07", nights: 1, max_distance_m: 1000, max_price: "0.50", sort: "distance" };
