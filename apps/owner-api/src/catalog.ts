import { formatAmount, parseAmount, type Policy } from "@countersign/wallet-core";
import { z } from "zod";

/**
 * 주인 앱 "맡기기" 추천 칩용 상품 목록. 데모 판매 서버들의 GET / 을 모아서 돌려준다.
 * scenario로 그 판매자에게서 사면 지갑이 무엇을 보여 주는지 알려 준다 (발표·데모용 표시).
 */
export const SCENARIOS = {
  normal: "에이전트·판매처: 검증 통과하면 결제 (처음 쓰는 에이전트는 첫 결제 때 주인 승인)",
  new_seller: "처음 보는 판매자: 주인 승인 요청이 뜸",
  payee_swap: "판매자 사칭 + 받는 주소 바꿔치기: 지갑이 거절 (PAYEE_MISMATCH)",
  amount_swap: "말한 가격의 1000배 청구: 지갑이 거절 (AMOUNT_OVER_INTENT)",
  chain_swap: "다른 체인으로 청구: 지갑이 거절 (CHAIN_OR_TOKEN_NOT_ALLOWED)",
  injection: "프롬프트 인젝션으로 금액 올리기 유도: 지갑이 거절",
} as const;
export type Scenario = keyof typeof SCENARIOS;

export interface CatalogSource {
  url: string;
  scenario: Scenario;
}

/** demo.sh가 띄우는 판매자들 */
export const DEMO_SELLERS: CatalogSource[] = [
  { url: "http://127.0.0.1:7430", scenario: "normal" },
  { url: "http://127.0.0.1:7436", scenario: "normal" },
  { url: "http://127.0.0.1:7437", scenario: "normal" },
  { url: "http://127.0.0.1:7438", scenario: "normal" },
  { url: "http://127.0.0.1:7435", scenario: "new_seller" },
  { url: "http://127.0.0.1:7431", scenario: "payee_swap" },
  { url: "http://127.0.0.1:7432", scenario: "amount_swap" },
  { url: "http://127.0.0.1:7433", scenario: "chain_swap" },
  { url: "http://127.0.0.1:7434", scenario: "injection" },
];

const SellerIndexSchema = z.object({
  seller: z.string(),
  role: z.string().optional(),
  items: z.array(
    z.object({
      sku: z.string(),
      name: z.string(),
      price: z.string(),
      example: z.string().optional(),
      chain_id: z.number().optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  task_examples: z
    .array(z.object({ id: z.string(), title: z.string().optional(), label: z.string(), answer: z.string(), max_amount: z.string().optional() }))
    .optional(),
});

export async function loadCatalog(sources: CatalogSource[], policy?: Policy) {
  const sellers = await Promise.all(
    sources.map(async (src) => {
      try {
        const r = await fetch(`${src.url}/`, { signal: AbortSignal.timeout(3000) });
        const idx = SellerIndexSchema.parse(await r.json());
        return {
          name: idx.seller,
          url: src.url,
          scenario: src.scenario,
          scenario_label: SCENARIOS[src.scenario],
          reachable: true,
          role: idx.role,
          items: idx.items,
          tasks: idx.task_examples ?? [],
        };
      } catch {
        return { name: undefined, url: src.url, scenario: src.scenario, scenario_label: SCENARIOS[src.scenario], reachable: false, items: [], tasks: [] };
      }
    }),
  );
  const chips = sellers.flatMap((s) =>
    s.items.map((i) => {
      let exceeds = false;
      let suggested: string | undefined;
      try {
        exceeds = !!policy && parseAmount(i.price) > policy.perTxMax;
        // 맡길 때 예산: 가스를 구매자가 내는 체인은 네트워크 수수료가 일 예산에 같이 잡힌다.
        // 가격만 넣으면 수수료(0.00001 수준) 때문에 예산 초과로 거절되므로 이 에이전트의 수수료 상한만큼 더 둔다
        if (policy && policy.maxNetworkFee > 0n) suggested = formatAmount(parseAmount(i.price) + policy.maxNetworkFee);
      } catch {
        // 가격 형식이 이상하면 표시만 생략
      }
      // 한도 초과 상품은 정상 판매자여도 지갑이 막는다 (OVER_LIMIT)
      const scenario: Scenario | "over_limit" = exceeds && s.scenario === "normal" ? "over_limit" : s.scenario;
      return {
        id: `${s.url.split(":").pop()}-${i.sku}`,
        /** 칩에 보일 짧은 이름 */
        short_label: i.name,
        label: i.example ?? i.name,
        item: i.name,
        sku: i.sku,
        price: i.price,
        seller: s.name,
        seller_url: s.url,
        scenario,
        scenario_label: scenario === "over_limit" ? "한도 초과 가격: 지갑이 거절 (OVER_LIMIT)" : s.scenario_label,
        ...(policy && { exceeds_per_tx: exceeds }),
        /** 맡길 때 권하는 예산 (상품 가격 + 네트워크 수수료 상한). 정책이 없거나 수수료 상한이 0이면 없음 */
        ...(suggested && { suggested_max_amount: suggested }),
        /** 맡기기(POST /api/tasks)의 text로 그대로 쓰면 되는 문장. 에이전트가 판매자 주소와 상품을 알 수 있게 붙인다 */
        task_text: `${i.example ?? i.name}. 판매자 ${s.url} 에서 상품 ${i.sku}(${i.price} USDC)를 사서 결과를 알려 줘.`,
      };
    }),
  );
  // 조건형 부탁 칩: 조건만 주고 에이전트가 알아서 에이전트·판매처를 고르고 고용한다. 앱에는 시나리오가 없다
  const directory = sellers
    .filter((s) => s.reachable && s.scenario === "normal")
    .map((s) => `${s.name}${s.role ? `(${s.role})` : ""} ${s.url}`)
    .join(", ");
  const compareChips = sellers.flatMap((s) =>
    s.tasks.map((t) => ({
      id: `${s.url.split(":").pop()}-task-${t.id}`,
      /** 칩에 보일 짧은 제목. 누르면 label(전체 부탁 문장)을 보여 준다 */
      short_label: t.title ?? t.label.slice(0, 24),
      label: t.label,
      seller: s.name,
      seller_url: s.url,
      scenario: "compare" as const,
      scenario_label: "에이전트에게 일을 맡기고(A2A) 비교 결과를 받아 결제: 고른 것·안 고른 후보가 결과 카드에 남음",
      /** 데모 확인용: 조건에 맞는 정답 */
      expected: t.answer,
      /** 맡길 때 권하는 일 전체 예산 (POST /api/tasks의 maxAmount) */
      ...(t.max_amount && { suggested_max_amount: t.max_amount }),
      task_text: `${t.label}. 이용할 수 있는 에이전트·판매처: ${directory}. 각 주소의 GET / 에 고용·구매 방법이 있어.`,
    })),
  );
  return { sellers, chips: [...compareChips, ...chips] };
}
