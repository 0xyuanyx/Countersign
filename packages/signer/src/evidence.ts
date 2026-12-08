import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalize, rpcUrlFor, rpcTransferReader, type ChainTransferReader } from "@countersign/hsp";
import { reject, resolvePolicy, type PolicyInput, type Rejection, type TwaTypedData } from "@countersign/wallet-core";
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, stringToHex, type Address, type Hex, type LocalAccount } from "viem";
import { z } from "zod";

/**
 * 결제 증거 기록 (PROJECT.md §6, EvidenceRegistry).
 * - signer는 결제에 서명할 때 그 승인(typed data)과 서명을 증거 초안으로 남긴다 (0600 파일, 서명은 어차피 체인에 공개되는 값).
 * - record_evidence 요청은 order_hash와 결제 거래 해시만 받는다. 기록할 내용은 요청이 아니라 signer 자기 초안에서 나온다.
 * - 보내기 전에 체인에서 다시 대조한다: 거래 성공 · finalized · 이 토큰 Transfer(에이전트 → 서명한 수취인, 서명 금액과 정확히 같음)
 *   · 같은 거래의 AuthorizationUsed nonce = 서명한 nonce. 하나라도 어긋나면 기록하지 않는다.
 * - 사용자 0번 계정이 레지스트리 owner로 거래를 보내고 가스를 낸다. 처음 보는 에이전트는 정책 해시로 먼저 등록한다.
 * - 같은 주문은 레지스트리가 한 번만 받는다 (recorded). 이미 있으면 새로 보내지 않는다.
 */
export const REGISTRY_ABI = parseAbi([
  "function recorded(bytes32) view returns (bool)",
  "function policyHashOf(address) view returns (bytes32)",
  "function registerAgent(address agent, bytes32 policyHash)",
  "function record(bytes32 orderHash, (address token, uint256 payChainId, string name, string version, address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce) a, bytes signature, bytes32 payTxHash) returns (bytes32)",
]);

const DraftSchema = z.object({
  order_hash: z.string(),
  agent_id: z.string(),
  typed_data_hash: z.string(),
  signature: z.string(),
  td: z.object({
    domain: z.object({ name: z.string().optional(), version: z.string().optional(), chainId: z.number(), verifyingContract: z.string() }),
    message: z.object({ from: z.string(), to: z.string(), value: z.string(), validAfter: z.string(), validBefore: z.string(), nonce: z.string() }),
  }),
  policy_hash: z.string(),
  pay_tx: z.string().optional(),
  evidence_tx: z.string().optional(),
  status: z.enum(["signed", "sent", "done"]).default("signed"),
});
export type EvidenceDraft = z.infer<typeof DraftSchema>;

export interface EvidenceResult {
  ok: true;
  op: "record_evidence";
  /** done: 기록 거래 영수증 확인(또는 이미 기록됨) / pending: 보냈는데 영수증 전 */
  status: "done" | "pending";
  tx_hash: Hex;
  chain_id: number;
  registry: Address;
}

/** 정책 해시: 정책 내용을 정해진 순서의 JSON으로 만든 keccak256 (bigint·Set·Map은 문자열·배열·객체로) */
export function policyHash(p: PolicyInput): Hex {
  const plain = JSON.parse(
    JSON.stringify(resolvePolicy(p), (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v instanceof Set ? [...v].map(String).sort() : v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [String(k), x])) : v,
    ),
  ) as unknown;
  return keccak256(stringToHex(canonicalize(plain)));
}

export class EvidenceDrafts {
  constructor(private readonly dir: string) {}
  private path(orderHash: string) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(orderHash)) throw new Error("order_hash 형식");
    return join(this.dir, `${orderHash.toLowerCase()}.json`);
  }
  get(orderHash: string): EvidenceDraft | undefined {
    const p = this.path(orderHash);
    if (!existsSync(p)) return undefined;
    try {
      return DraftSchema.parse(JSON.parse(readFileSync(p, "utf8")));
    } catch {
      return undefined;
    }
  }
  put(d: EvidenceDraft): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const p = this.path(d.order_hash);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 });
    renameSync(tmp, p);
    chmodSync(p, 0o600);
  }
  /** 서명 직후 초안 저장 */
  saveSigned(input: { orderHash: Hex; agentId: string; typedDataHash: Hex; signature: Hex; td: TwaTypedData; policy: PolicyInput }): void {
    const m = input.td.message;
    this.put({
      order_hash: input.orderHash.toLowerCase(),
      agent_id: input.agentId,
      typed_data_hash: input.typedDataHash,
      signature: input.signature,
      td: {
        domain: {
          ...(input.td.domain.name !== undefined && { name: input.td.domain.name }),
          ...(input.td.domain.version !== undefined && { version: input.td.domain.version }),
          chainId: input.td.domain.chainId,
          verifyingContract: input.td.domain.verifyingContract,
        },
        message: { from: m.from, to: m.to, value: m.value.toString(), validAfter: m.validAfter.toString(), validBefore: m.validBefore.toString(), nonce: m.nonce },
      },
      policy_hash: policyHash(input.policy),
      status: "signed",
    });
  }
}

/** 레지스트리 쪽 (읽기·쓰기). 테스트에서 바꿔 끼운다 */
export interface RegistryPort {
  recorded(orderHash: Hex): Promise<boolean>;
  policyHashOf(agent: Address): Promise<Hex>;
  /** 거래를 보내고 해시를 돌려준다 (영수증은 waitReceipt로) */
  registerAgent(agent: Address, policyHash: Hex): Promise<Hex>;
  record(args: { orderHash: Hex; draft: EvidenceDraft; payTxHash: Hex }): Promise<Hex>;
  /** true 성공 / false 실패 / undefined 아직 */
  waitReceipt(tx: Hex): Promise<boolean | undefined>;
}

export function rpcRegistry(owner: LocalAccount, registry: Address, chainId: number, env: NodeJS.ProcessEnv = process.env, receiptTimeoutMs = 60_000): RegistryPort {
  const url = rpcUrlFor(chainId, env);
  if (!url) throw new Error(`증거 체인 ${chainId} RPC 주소 없음`);
  const pub = createPublicClient({ transport: http(url, { timeout: 15_000 }) });
  const wallet = createWalletClient({ account: owner, transport: http(url, { timeout: 15_000 }) });
  const chain = { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: [url] } } } as const;
  return {
    recorded: (h) => pub.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "recorded", args: [h] }),
    policyHashOf: (a) => pub.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "policyHashOf", args: [a] }),
    async registerAgent(agent, ph) {
      const { request } = await pub.simulateContract({ account: owner, address: registry, abi: REGISTRY_ABI, functionName: "registerAgent", args: [agent, ph], chain });
      return wallet.writeContract(request);
    },
    async record({ orderHash, draft, payTxHash }) {
      const d = draft.td;
      const a = {
        token: d.domain.verifyingContract as Address,
        payChainId: BigInt(d.domain.chainId),
        name: d.domain.name ?? "",
        version: d.domain.version ?? "",
        from: d.message.from as Address,
        to: d.message.to as Address,
        value: BigInt(d.message.value),
        validAfter: BigInt(d.message.validAfter),
        validBefore: BigInt(d.message.validBefore),
        nonce: d.message.nonce as Hex,
      };
      const { request } = await pub.simulateContract({ account: owner, address: registry, abi: REGISTRY_ABI, functionName: "record", args: [orderHash, a, draft.signature as Hex, payTxHash], chain });
      return wallet.writeContract(request);
    },
    async waitReceipt(tx) {
      try {
        const r = await pub.waitForTransactionReceipt({ hash: tx, timeout: receiptTimeoutMs });
        return r.status === "success";
      } catch {
        return undefined;
      }
    },
  };
}

export interface EvidenceDeps {
  drafts: EvidenceDrafts;
  registry: RegistryPort;
  registryAddress: Address;
  chainId: number;
  chain?: ChainTransferReader;
}

/** record_evidence 처리. 한 번에 하나씩 부른다 (사용자 계정 nonce가 겹치지 않게) */
export function makeRecordEvidence(deps: EvidenceDeps) {
  const chain = deps.chain ?? rpcTransferReader();
  const fail = (why: string) => reject("EVIDENCE_FAILED", "evidence", why);
  return async (orderHash: Hex, payTxHash: Hex): Promise<EvidenceResult | Rejection> => {
    const draft = deps.drafts.get(orderHash);
    if (!draft) return fail("이 signer가 서명한 주문이 아님");
    const result = (tx: string, status: "done" | "pending"): EvidenceResult => ({
      ok: true,
      op: "record_evidence",
      status,
      tx_hash: tx as Hex,
      chain_id: deps.chainId,
      registry: deps.registryAddress,
    });
    if (draft.pay_tx && draft.pay_tx.toLowerCase() !== payTxHash.toLowerCase()) return fail("이 주문에 이미 다른 결제 거래로 기록함");

    // 이미 보낸 기록: 새로 보내지 않고 결과만 확인
    if (draft.evidence_tx) {
      if (draft.status === "done") return result(draft.evidence_tx, "done");
      const ok = await deps.registry.waitReceipt(draft.evidence_tx as Hex);
      if (ok === true) {
        deps.drafts.put({ ...draft, status: "done" });
        return result(draft.evidence_tx, "done");
      }
      if (ok === undefined) return result(draft.evidence_tx, "pending");
      // 실패한 기록 거래: 아래에서 다시 보낸다
    }

    // 체인 대조: 서명한 승인 그대로 돈이 움직였고 finalized인지
    const m = draft.td.message;
    let r;
    try {
      r = await chain.transferFinality(draft.td.domain.chainId, payTxHash, draft.td.domain.verifyingContract as Address, m.to as Address, m.from as Address);
    } catch {
      return fail("결제 체인 조회 실패");
    }
    if (r.state !== "finalized") return fail(r.state === "not_final" ? "결제 거래가 아직 finalized 전" : r.state === "reverted" ? "결제 거래가 실패함" : "결제 거래에 서명한 Transfer가 없음");
    if (r.value !== BigInt(m.value)) return fail("결제 거래 금액이 서명 금액과 다름");
    if (!r.nonces?.some((n) => n.toLowerCase() === m.nonce.toLowerCase())) return fail("결제 거래가 서명한 승인(nonce)을 쓰지 않음");

    try {
      if (await deps.registry.recorded(orderHash)) {
        deps.drafts.put({ ...draft, pay_tx: payTxHash, status: "done" });
        return draft.evidence_tx ? result(draft.evidence_tx, "done") : fail("레지스트리에 이미 기록된 주문 (기록 거래 해시는 모름)");
      }
      if (/^0x0{64}$/.test(await deps.registry.policyHashOf(m.from as Address))) {
        const reg = await deps.registry.registerAgent(m.from as Address, draft.policy_hash as Hex);
        if ((await deps.registry.waitReceipt(reg)) !== true) return fail("에이전트 등록 거래가 확인되지 않음");
      }
      const tx = await deps.registry.record({ orderHash, draft, payTxHash });
      deps.drafts.put({ ...draft, pay_tx: payTxHash, evidence_tx: tx, status: "sent" });
      const ok = await deps.registry.waitReceipt(tx);
      if (ok === true) {
        deps.drafts.put({ ...draft, pay_tx: payTxHash, evidence_tx: tx, status: "done" });
        return result(tx, "done");
      }
      if (ok === undefined) return result(tx, "pending");
      return fail("기록 거래가 체인에서 실패함");
    } catch (e) {
      // 거래 내용·서명은 로그에 찍지 않는다. 짧은 이유만
      const msg = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "알 수 없는 오류";
      return fail(`기록 거래를 보내지 못함: ${msg}`);
    }
  };
}
