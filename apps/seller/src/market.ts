import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * 시장 분석 에이전트 (market-data): **실제 시세**를 공개 출처에서 가져와 정리·분석해 주고 그 일에 수수료를 받는다.
 * 시세 자체를 파는 게 아니다 (공개 시세는 공짜). 출처는 Yahoo Finance 공개 차트 응답(지연될 수 있음)이고 납품물에 출처와 기준 시각을 적는다.
 * 출처가 막히면 마지막으로 받은 값을 "○시 기준"으로 쓴다. 그것도 없으면 주문 전에 거절한다 (수수료를 받지 않는다).
 */

export interface Quote {
  symbol: string;
  name: string;
  currency: string;
  price: number;
  prevClose: number;
  changePct: number;
  /** 최근 5거래일 종가 (오래된 것부터) */
  closes: number[];
  high52: number;
  low52: number;
  /** 시세 시각 (unix초) */
  at: number;
}

export type QuoteFetcher = (symbol: string) => Promise<Quote>;

/** Yahoo Finance 공개 차트 (키 없음). 실패하면 throw */
export const yahooFetcher: QuoteFetcher = async (symbol) => {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`, {
    headers: { "User-Agent": "Mozilla/5.0 (countersign-demo)" },
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error(`시세 출처 응답 ${r.status}`);
  const j = (await r.json()) as {
    chart?: { result?: { meta: Record<string, unknown>; indicators?: { quote?: { close?: (number | null)[] }[] } }[] | null };
  };
  const res = j.chart?.result?.[0];
  const m = res?.meta;
  if (!m || typeof m.regularMarketPrice !== "number") throw new Error("시세 없음");
  const closes = (res.indicators?.quote?.[0]?.close ?? []).filter((x): x is number => typeof x === "number");
  const price = m.regularMarketPrice;
  const prev = typeof m.chartPreviousClose === "number" ? m.chartPreviousClose : (closes.at(-2) ?? price);
  const prevClose = closes.length >= 2 ? closes.at(-2)! : prev;
  return {
    symbol,
    name: String(m.longName ?? m.shortName ?? symbol),
    currency: String(m.currency ?? ""),
    price,
    prevClose,
    changePct: typeof m.regularMarketChangePercent === "number" ? m.regularMarketChangePercent : prevClose ? ((price - prevClose) / prevClose) * 100 : 0,
    closes,
    high52: typeof m.fiftyTwoWeekHigh === "number" ? m.fiftyTwoWeekHigh : price,
    low52: typeof m.fiftyTwoWeekLow === "number" ? m.fiftyTwoWeekLow : price,
    at: typeof m.regularMarketTime === "number" ? m.regularMarketTime : Math.floor(Date.now() / 1000),
  };
};

/** 자주 묻는 종목의 한국어 이름 → 코드. 그 밖은 코드로 받는다 (005930, NVDA) */
const KO_NAMES: Record<string, string> = {
  삼성전자: "005930.KS",
  삼성전자우: "005935.KS",
  sk하이닉스: "000660.KS",
  하이닉스: "000660.KS",
  lg에너지솔루션: "373220.KS",
  삼성바이오로직스: "207940.KS",
  현대차: "005380.KS",
  현대자동차: "005380.KS",
  기아: "000270.KS",
  셀트리온: "068270.KS",
  naver: "035420.KS",
  네이버: "035420.KS",
  카카오: "035720.KS",
  sk스퀘어: "402340.KS",
  kb금융: "105560.KS",
  포스코홀딩스: "005490.KS",
  엔비디아: "NVDA",
  애플: "AAPL",
  마이크로소프트: "MSFT",
  아마존: "AMZN",
  알파벳: "GOOGL",
  구글: "GOOGL",
  테슬라: "TSLA",
  메타: "META",
  브로드컴: "AVGO",
  코스피: "^KS11",
  코스닥: "^KQ11",
  나스닥: "^IXIC",
  "s&p500": "^GSPC",
  sp500: "^GSPC",
  다우: "^DJI",
  원달러: "KRW=X",
  "usd/krw": "KRW=X",
  환율: "KRW=X",
};
const KO_LABEL: Record<string, string> = {
  "005930.KS": "삼성전자",
  "005935.KS": "삼성전자우",
  "000660.KS": "SK하이닉스",
  "373220.KS": "LG에너지솔루션",
  "207940.KS": "삼성바이오로직스",
  "005380.KS": "현대차",
  "000270.KS": "기아",
  "068270.KS": "셀트리온",
  "035420.KS": "NAVER",
  "035720.KS": "카카오",
  "402340.KS": "SK스퀘어",
  "105560.KS": "KB금융",
  "005490.KS": "POSCO홀딩스",
  NVDA: "엔비디아",
  AAPL: "애플",
  MSFT: "마이크로소프트",
  AMZN: "아마존",
  GOOGL: "알파벳",
  TSLA: "테슬라",
  META: "메타",
  AVGO: "브로드컴",
  "^KS11": "코스피",
  "^KQ11": "코스닥",
  "^IXIC": "나스닥 종합",
  "^GSPC": "S&P 500",
  "^DJI": "다우존스",
  "KRW=X": "원/달러 환율",
};

/** 상품별 기본 종목 */
export const DEFAULT_SYMBOLS: Record<string, string[]> = {
  "kospi-bluechip-brief": ["005930.KS", "000660.KS", "373220.KS", "207940.KS", "005380.KS"],
  "nasdaq-bigtech-brief": ["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL"],
  "market-overview": ["^KS11", "^KQ11", "^IXIC", "^GSPC", "KRW=X"],
};

/** 에이전트가 보낸 종목 하나를 코드로. 6자리 숫자는 코스피(.KS)로 본다. 못 읽으면 undefined */
export function toSymbol(v: string): string | undefined {
  const s = v.trim();
  if (!s) return undefined;
  const ko = KO_NAMES[s.toLowerCase().replace(/\s/g, "")];
  if (ko) return ko;
  if (/^\d{6}$/.test(s)) return `${s}.KS`;
  if (/^\d{6}\.(KS|KQ)$/i.test(s)) return s.toUpperCase();
  if (/^\^?[A-Za-z]{1,6}(=X)?$/.test(s)) return s.toUpperCase();
  return undefined;
}

export type SymbolCheck = { ok: true; symbols: string[] } | { ok: false; error: string };
/** 상품과 조건으로 종목 목록 (최대 5개). 관심 종목 브리핑(watchlist-brief)은 conditions.symbols가 필요하다 */
export function symbolsFor(sku: string, conditions: Record<string, unknown> | undefined): SymbolCheck {
  const raw = conditions?.symbols ?? conditions?.tickers ?? conditions?.stocks;
  if (raw === undefined || raw === "") {
    const d = DEFAULT_SYMBOLS[sku];
    return d ? { ok: true, symbols: d } : { ok: false, error: 'conditions.symbols가 필요함 (예: "005930,NVDA" 또는 "삼성전자,엔비디아", 최대 5개)' };
  }
  const parts = String(raw).split(/[,\s/]+/).filter(Boolean);
  if (parts.length > 5) return { ok: false, error: "종목은 한 번에 5개까지" };
  const out: string[] = [];
  for (const p of parts) {
    const s = toSymbol(p);
    if (!s) return { ok: false, error: `종목 '${p}'를 읽을 수 없음: 종목 코드로 보내 주세요 (예: 005930, NVDA)` };
    if (!out.includes(s)) out.push(s);
  }
  return { ok: true, symbols: out };
}

/** 마지막으로 받은 시세 (출처가 막혔을 때 쓴다). 파일이 있으면 다시 켜도 남는다 */
export class QuoteCache {
  private mem = new Map<string, Quote>();
  constructor(private readonly path?: string) {
    if (path && existsSync(path)) {
      try {
        for (const q of JSON.parse(readFileSync(path, "utf8")) as Quote[]) this.mem.set(q.symbol, q);
      } catch {
        // 깨진 캐시는 버린다
      }
    }
  }
  get(s: string) {
    return this.mem.get(s);
  }
  put(q: Quote) {
    this.mem.set(q.symbol, q);
    if (this.path) {
      try {
        mkdirSync(dirname(this.path), { recursive: true });
        writeFileSync(this.path, JSON.stringify([...this.mem.values()]));
      } catch {
        // 저장 실패는 납품을 막지 않는다
      }
    }
  }
}

export type Fetched = { quote: Quote; cached: boolean };
/** 시세를 받는다. 실패하면 캐시. 둘 다 없으면 error */
export async function getQuotes(symbols: string[], fetcher: QuoteFetcher, cache: QuoteCache): Promise<{ ok: true; rows: Fetched[] } | { ok: false; error: string }> {
  const rows: Fetched[] = [];
  for (const s of symbols) {
    try {
      const q = await fetcher(s);
      cache.put(q);
      rows.push({ quote: q, cached: false });
    } catch {
      const c = cache.get(s);
      if (!c) return { ok: false, error: `'${s}' 시세를 지금 가져올 수 없음 (출처 응답 없음, 없는 종목일 수 있음)` };
      rows.push({ quote: c, cached: true });
    }
  }
  return { ok: true, rows };
}

const fmt = (n: number, cur: string, symbol = "") =>
  symbol.startsWith("^")
    ? `${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}pt`
    : cur === "KRW" ? `${Math.round(n).toLocaleString("ko-KR")}원` : cur === "USD" ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}` : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const pct = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`;
const kst = (unix: number) => {
  const d = new Date(unix * 1000 + 9 * 3600_000).toISOString();
  return `${d.slice(5, 7)}/${d.slice(8, 10)} ${d.slice(11, 16)} KST`;
};

/** 규칙으로 만든 한 줄 해설 (판단·추천이 아니다) */
function comment(q: Quote): string {
  const fromHigh = q.high52 ? ((q.price - q.high52) / q.high52) * 100 : 0;
  const pos = q.high52 > q.low52 ? ((q.price - q.low52) / (q.high52 - q.low52)) * 100 : 50;
  const trend = q.closes.length >= 2 ? ((q.closes.at(-1)! - q.closes[0]!) / q.closes[0]!) * 100 : 0;
  return `5거래일 ${pct(trend)}, 52주 범위의 ${Math.round(pos)}% 위치(고점 대비 ${pct(fromHigh)})`;
}

/** 납품물 + 확인서용 줄 */
export function analyze(title: string, rows: Fetched[]) {
  const asOf = Math.max(...rows.map((r) => r.quote.at));
  const anyCached = rows.some((r) => r.cached);
  const up = rows.filter((r) => r.quote.changePct > 0).length;
  const best = [...rows].sort((a, b) => b.quote.changePct - a.quote.changePct)[0]!;
  const worst = [...rows].sort((a, b) => a.quote.changePct - b.quote.changePct)[0]!;
  const label = (q: Quote) => KO_LABEL[q.symbol] ?? q.name;
  return {
    title,
    as_of: kst(asOf),
    source: "Yahoo Finance 공개 시세 (지연될 수 있음)",
    ...(anyCached && { note: "출처 응답이 없어 일부는 마지막으로 받은 값입니다 (기준 시각 참고)" }),
    summary: `${rows.length}개 중 ${up}개 상승. 가장 강한 것 ${label(best.quote)} ${pct(best.quote.changePct)}, 가장 약한 것 ${label(worst.quote)} ${pct(worst.quote.changePct)}.`,
    rows: rows.map(({ quote: q, cached }) => ({
      name: `${label(q)} ${q.symbol.replace(/\.(KS|KQ)$/, "")}`,
      value: fmt(q.price, q.currency, q.symbol),
      change: pct(q.changePct),
      note: `${comment(q)}${cached ? ` · ${kst(q.at)} 값` : ""}`,
    })),
    disclaimer: "공개 시세를 정리한 참고 자료이며 투자 권유가 아닙니다.",
  };
}
