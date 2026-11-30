import { rpcUrlFor } from "@countersign/hsp";
import { createPublicClient, erc20Abi, http, parseEventLogs, type Address } from "viem";
import type { BalanceReader, ChainFinalityReader } from "./service.js";

/** 공개 RPC로 잔액을 읽기만 한다 (주소 표는 @countersign/hsp KNOWN_RPC, 다른 체인은 COUNTERSIGN_RPC_<chainId>) */
export function rpcBalanceReader(env: NodeJS.ProcessEnv = process.env): BalanceReader & {
  nativeBalance(chainId: number, owner: Address): Promise<bigint>;
} {
  const client = (chainId: number) => {
    const url = rpcUrlFor(chainId, env);
    if (!url) throw new Error(`체인 ${chainId} RPC 주소 없음`);
    return createPublicClient({ transport: http(url, { timeout: 10_000 }) });
  };
  return {
    async usdcBalance(chainId: number, token: Address, owner: Address): Promise<bigint> {
      return client(chainId).readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
    },
    async nativeBalance(chainId: number, owner: Address): Promise<bigint> {
      return client(chainId).getBalance({ address: owner });
    },
  };
}

/** 공개 RPC로 결제 거래가 체인에서 최종 확정됐는지 본다 (읽기만) */
export function rpcChainFinality(env: NodeJS.ProcessEnv = process.env): ChainFinalityReader {
  return {
    async transferFinality(chainId, txHash, token, from, to) {
      const url = rpcUrlFor(chainId, env);
      if (!url) throw new Error(`체인 ${chainId} RPC 주소 없음`);
      const c = createPublicClient({ transport: http(url, { timeout: 10_000 }) });
      const receipt = await c.getTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") return { state: "reverted" };
      const fin = await c.getBlock({ blockTag: "finalized" });
      if (receipt.blockNumber > fin.number) return { state: "not_final" };
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const hit = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).find(
        (l) => same(l.address, token) && same(l.args.from, from) && same(l.args.to, to),
      );
      return hit ? { state: "finalized", value: hit.args.value } : { state: "no_transfer" };
    },
  };
}
