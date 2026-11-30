import { createPublicClient, erc20Abi, http, parseEventLogs, type Address, type Hex } from "viem";
import { rpcUrlFor } from "./config.js";

/**
 * 결제 거래를 체인에서 직접 확인한다 (읽기만). HSP가 최종 확정 대신 오류(QA에서 본 30001·10003)를 줄 때 지갑·판매 서버가 쓴다.
 * 거래가 성공했고 체인의 finalized 블록 안에 있으며, 그 안에 token의 Transfer(→ to, from을 주면 from → to)가 있을 때만 finalized.
 */
export type TransferFinality =
  | { state: "finalized"; value: bigint; from: Address; blockTime: number }
  | { state: "not_final" | "reverted" | "no_transfer" };

export interface ChainTransferReader {
  transferFinality(chainId: number, txHash: Hex, token: Address, to: Address, from?: Address): Promise<TransferFinality>;
}

export function rpcTransferReader(env: NodeJS.ProcessEnv = process.env): ChainTransferReader {
  return {
    async transferFinality(chainId, txHash, token, to, from) {
      const url = rpcUrlFor(chainId, env);
      if (!url) throw new Error(`체인 ${chainId} RPC 주소 없음`);
      const c = createPublicClient({ transport: http(url, { timeout: 10_000 }) });
      const receipt = await c.getTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") return { state: "reverted" };
      const fin = await c.getBlock({ blockTag: "finalized" });
      if (receipt.blockNumber > fin.number) return { state: "not_final" };
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const hit = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).find(
        (l) => same(l.address, token) && same(l.args.to, to) && (!from || same(l.args.from, from)),
      );
      if (!hit) return { state: "no_transfer" };
      const block = await c.getBlock({ blockNumber: receipt.blockNumber });
      return { state: "finalized", value: hit.args.value, from: hit.args.from, blockTime: Number(block.timestamp) };
    },
  };
}
