import { appendFileSync } from "node:fs";
import { rpcUrlFor } from "@countersign/hsp";
import { reject, type Rejection } from "@countersign/wallet-core";
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex, type LocalAccount } from "viem";

/**
 * 체인 위 한도 확인 (선택, 기본 꺼짐). HSK 테스트넷 SpendingVault(contracts/src/SpendingVault.sol)를 서명 직전에 본다.
 * 1) 읽기: 정지 여부, 1회 한도, 오늘 남은 한도, 금고 에이전트, 토큰 소수점(6이어야 USDC 최소 단위와 바로 비교)
 * 2) 넘으면 서명하지 않는다 (ONCHAIN_LIMIT)
 * 3) 안 넘으면 금고 spend(sink, 금액)로 오늘 예산을 체인 위에서 차감하고, 그 거래가 성공해야 서명한다
 * 확인을 못 하면(RPC 오류 등) 서명하지 않는다 (AGENTS.md 규칙 5).
 */
const VAULT_ABI = parseAbi([
  "function paused() view returns (bool)",
  "function perTxLimit() view returns (uint256)",
  "function remainingToday() view returns (uint256)",
  "function agent() view returns (address)",
  "function token() view returns (address)",
  "function spend(address to, uint256 amount)",
]);
const ERC20_DECIMALS = parseAbi(["function decimals() view returns (uint8)"]);

export interface VaultState {
  block: bigint;
  paused: boolean;
  perTxLimit: bigint;
  remainingToday: bigint;
  agent: Address;
  decimals: number;
}

export interface VaultPort {
  read(): Promise<VaultState>;
  /** spend 거래를 보내고 영수증까지 기다린다 */
  spend(account: LocalAccount, sink: Address, amount: bigint): Promise<{ tx: Hex; success: boolean }>;
}

export interface VaultPass {
  ok: true;
  vault: Address;
  block: string;
  spendTx: Hex;
}

export interface VaultGateDeps {
  vault: Address;
  sink: Address;
  port: VaultPort;
  /** 확인 기록 (공개값만: 주소·금액·거래 해시) */
  logPath?: string;
}

export type VaultGate = (account: LocalAccount, amount: bigint, orderRef: string) => Promise<VaultPass | Rejection>;

export function makeVaultGate(deps: VaultGateDeps): VaultGate {
  const log = (o: Record<string, unknown>) => {
    if (!deps.logPath) return;
    try {
      appendFileSync(deps.logPath, JSON.stringify({ at: new Date().toISOString(), vault: deps.vault, ...o }) + "\n", { mode: 0o600 });
    } catch {
      // 기록 실패는 판단에 영향 없음
    }
  };
  const no = (orderRef: string, amount: bigint, why: string, extra: Record<string, unknown> = {}) => {
    log({ order_ref: orderRef, amount: amount.toString(), result: "rejected", why, ...extra });
    return reject("ONCHAIN_LIMIT", "chain", why);
  };
  return async (account, amount, orderRef) => {
    let s: VaultState;
    try {
      s = await deps.port.read();
    } catch {
      return no(orderRef, amount, "체인 위 금고 한도를 읽지 못함");
    }
    const at = { block: s.block.toString(), per_tx_limit: s.perTxLimit.toString(), remaining_today: s.remainingToday.toString() };
    if (s.decimals !== 6) return no(orderRef, amount, "금고 토큰 소수점이 6이 아님", at);
    if (s.agent.toLowerCase() !== account.address.toLowerCase()) return no(orderRef, amount, "이 에이전트는 금고의 에이전트가 아님", at);
    if (s.paused) return no(orderRef, amount, "사용자가 체인 위 금고를 정지함", at);
    if (amount > s.perTxLimit) return no(orderRef, amount, `체인 위 금고 1회 한도(${s.perTxLimit} 최소 단위) 초과`, at);
    if (amount > s.remainingToday) return no(orderRef, amount, `체인 위 금고 오늘 남은 한도(${s.remainingToday} 최소 단위) 초과`, at);
    let r: { tx: Hex; success: boolean };
    try {
      r = await deps.port.spend(account, deps.sink, amount);
    } catch {
      return no(orderRef, amount, "체인 위 금고 차감 거래를 확인하지 못함", at);
    }
    if (!r.success) return no(orderRef, amount, "체인 위 금고가 차감을 거부함", { ...at, spend_tx: r.tx });
    log({ order_ref: orderRef, amount: amount.toString(), result: "passed", ...at, spend_tx: r.tx });
    return { ok: true, vault: deps.vault, block: s.block.toString(), spendTx: r.tx };
  };
}

export function rpcVault(vault: Address, chainId: number, env: NodeJS.ProcessEnv = process.env): VaultPort {
  const url = rpcUrlFor(chainId, env);
  if (!url) throw new Error(`금고 체인 ${chainId} RPC 주소 없음`);
  const pub = createPublicClient({ transport: http(url, { timeout: 15_000 }) });
  const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: [url] } } } as const;
  const rd = <T>(functionName: "paused" | "perTxLimit" | "remainingToday" | "agent" | "token", blockNumber: bigint) =>
    pub.readContract({ address: vault, abi: VAULT_ABI, functionName, blockNumber }) as Promise<T>;
  return {
    async read() {
      const block = await pub.getBlockNumber();
      const [paused, perTxLimit, remainingToday, agent, token] = await Promise.all([
        rd<boolean>("paused", block),
        rd<bigint>("perTxLimit", block),
        rd<bigint>("remainingToday", block),
        rd<Address>("agent", block),
        rd<Address>("token", block),
      ]);
      const decimals = await pub.readContract({ address: token, abi: ERC20_DECIMALS, functionName: "decimals" });
      return { block, paused, perTxLimit, remainingToday, agent, decimals };
    },
    async spend(account, sink, amount) {
      const wallet = createWalletClient({ account, chain, transport: http(url, { timeout: 15_000 }) });
      const { request } = await pub.simulateContract({ account, address: vault, abi: VAULT_ABI, functionName: "spend", args: [sink, amount], chain });
      const tx = await wallet.writeContract(request);
      const rc = await pub.waitForTransactionReceipt({ hash: tx, timeout: 60_000 });
      return { tx, success: rc.status === "success" };
    },
  };
}
