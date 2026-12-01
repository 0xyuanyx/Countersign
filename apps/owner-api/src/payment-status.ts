import { loadHspConfig, McpHspClient, type HspConfig } from "@countersign/hsp";

export type PaymentStatus = { state: "ready"; chainId?: number } | { state: "mock" | "ip_blocked" | "unavailable" };

const explicitIpDenial = /\bip(?: address)?\b.{0,80}\b(?:not (?:allowlisted|whitelisted|allowed)|not (?:on|in) (?:the )?(?:ip )?(?:allow|white)[ -]?list|(?:allow|white)[ -]?list required)\b/i;

export function createPaymentStatus(readConfig: () => HspConfig = loadHspConfig): () => Promise<PaymentStatus> {
  let checking: Promise<PaymentStatus> | undefined;
  // 확인 결과를 잠깐 저장한다: 준비됨은 30초(접수마다 HSP에 다시 붙지 않게), IP 차단은 60초, 연결 실패는 5초
  let last: { status: PaymentStatus; until: number } | undefined;

  async function probe(): Promise<PaymentStatus> {
    let client: McpHspClient | undefined;
    try {
      const config = readConfig();
      if (config.mode === "mock") return { state: "mock" };
      client = new McpHspClient(config.mcpUrl, { merchantName: config.merchantName });
      const options = { signal: AbortSignal.timeout(5_000) };
      await client.connect(options);
      const chains = (await client.getChainConfig(options)).chains;
      return chains.some((c) => c.chain_id === config.payChainId && c.tokens.USDC)
        ? { state: "ready", chainId: config.payChainId }
        : { state: "unavailable" };
    } catch (error) {
      // HSP는 허용 목록에 없는 IP를 403으로 막는다. 403이거나 IP 거부 문구가 있으면 허용 목록 안내를 띄운다.
      // HSP 응답 원문은 앱에 전달하지 않는다.
      const forbidden = (error as { code?: unknown } | undefined)?.code === 403;
      return { state: forbidden || (error instanceof Error && explicitIpDenial.test(error.message)) ? "ip_blocked" : "unavailable" };
    } finally {
      await client?.close().catch(() => undefined);
    }
  }

  return async () => {
    if (last && Date.now() < last.until) return last.status;
    checking ??= probe().then((status) => {
      const ttl = { ready: 30_000, ip_blocked: 60_000, unavailable: 5_000, mock: 0 }[status.state];
      last = ttl ? { status, until: Date.now() + ttl } : undefined;
      return status;
    }).finally(() => { checking = undefined; });
    return checking;
  };
}
