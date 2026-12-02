import { createPublicClient, erc20Abi, http, parseAbi, parseEventLogs, type Address, type Hex } from "viem";
import { rpcUrlFor } from "./config.js";

/**
 * 결제 거래를 체인에서 직접 확인한다 (읽기만). 지갑·판매 서버가 HSP 조회만 믿지 않고 체인 USDC Transfer와 대조할 때 쓴다.
 * 거래가 성공했고 그 안에 token의 Transfer(→ to, from을 주면 from → to)가 있으면
 * - finalized 블록 안이면 "finalized"
 * - 아직 finalized 전이면 "not_final" (그래도 거래 내용 value·from은 같이 준다: 안전 확인 단계 대조용)
 * nonces: 같은 거래의 EIP-3009 AuthorizationUsed(authorizer = from) nonce 목록 (서명한 승인과 거래를 묶을 때)
 */
export interface TransferSeen {
  value: bigint;
  from: Address;
  blockTime: number;
  nonces?: Hex[];
  /** 거래가 든 블록부터 지금 최신 블록까지 블록 수 (1 = 방금 들어감) */
  confirmations?: number;
}
export type TransferFinality =
  | ({ state: "finalized" } & TransferSeen)
  | ({ state: "not_final" } & Partial<TransferSeen>)
  | { state: "reverted" | "no_transfer"; value?: undefined; from?: undefined; blockTime?: undefined; nonces?: undefined; confirmations?: undefined };

export interface ChainTransferReader {
  transferFinality(chainId: number, txHash: Hex, token: Address, to: Address, from?: Address): Promise<TransferFinality>;
}

const AUTH_USED_ABI = parseAbi(["event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)"]);

export function rpcTransferReader(env: NodeJS.ProcessEnv = process.env): ChainTransferReader {
  return {
    async transferFinality(chainId, txHash, token, to, from) {
      const url = rpcUrlFor(chainId, env);
      if (!url) throw new Error(`체인 ${chainId} RPC 주소 없음`);
      const c = createPublicClient({ transport: http(url, { timeout: 10_000 }) });
      const receipt = await c.getTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") return { state: "reverted" };
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const hit = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).find(
        (l) => same(l.address, token) && same(l.args.to, to) && (!from || same(l.args.from, from)),
      );
      if (!hit) return { state: "no_transfer" };
      const nonces = parseEventLogs({ abi: AUTH_USED_ABI, eventName: "AuthorizationUsed", logs: receipt.logs, strict: false })
        .filter((l) => same(l.address, token) && !!l.args.authorizer && same(l.args.authorizer, hit.args.from) && !!l.args.nonce)
        .map((l) => l.args.nonce as Hex);
      const [block, latest] = await Promise.all([c.getBlock({ blockNumber: receipt.blockNumber }), c.getBlockNumber()]);
      const seen: TransferSeen = {
        value: hit.args.value,
        from: hit.args.from,
        blockTime: Number(block.timestamp),
        nonces,
        confirmations: Number(latest - receipt.blockNumber) + 1,
      };
      const fin = await c.getBlock({ blockTag: "finalized" });
      if (receipt.blockNumber > fin.number) return { state: "not_final", ...seen };
      return { state: "finalized", ...seen };
    },
  };
}
