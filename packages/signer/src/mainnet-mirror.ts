import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { REGISTRY_ABI } from "./evidence.js";

/**
 * HSK 메인넷 따라 기록 (contracts/script/mirror-mainnet.sh를 상시로).
 * - 원본: signer가 HSK 테스트넷 EvidenceRegistry에 남긴 registerAgent·record 거래. 그 입력값을 메인넷 레지스트리에 그대로 다시 보낸다.
 * - record는 메인넷 컨트랙트가 에이전트 EIP-3009 서명을 다시 검증한다 → 원본 서명이 아닌 값은 메인넷에서도 통과하지 못한다.
 * - signer와 따로 도는 프로세스다. 결제·테스트넷 기록과 아무것도 나누지 않으므로 여기서 실패해도 결제는 영향이 없다.
 * - 메인넷 키(배포 키)는 이 프로세스에만 있다. signer에는 넣지 않는다.
 * - 이미 기록된 주문·같은 정책 해시는 건너뛴다 (멱등). 연기 테스트 기록(수취인 0x…dEaD)은 옮기지 않는다.
 */

export const SMOKE_PAYEE = "0x000000000000000000000000000000000000dEaD" as Address;

/** 원본 레지스트리로 간 성공 거래 하나 */
export interface SourceCall {
  hash: Hex;
  block: bigint;
  index: number;
  input: Hex;
}

export interface SourcePort {
  latestBlock(): Promise<bigint>;
  /** [from, to] 사이에 원본 레지스트리가 이벤트를 낸 거래들 (오래된 순, 레지스트리로 직접 간 것만) */
  calls(from: bigint, to: bigint): Promise<SourceCall[]>;
}

export type RecordArgs = readonly [Hex, MirrorAuthorization, Hex, Hex];
export interface MirrorAuthorization {
  token: Address;
  payChainId: bigint;
  name: string;
  version: string;
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export interface TargetPort {
  recorded(orderHash: Hex): Promise<boolean>;
  policyHashOf(agent: Address): Promise<Hex>;
  /** 거래를 보내고 영수증까지 기다린다. 실패면 throw */
  registerAgent(agent: Address, policyHash: Hex): Promise<Hex>;
  record(args: RecordArgs): Promise<Hex>;
}

export type MirrorEvent =
  | { kind: "sent"; method: "registerAgent" | "record"; source: Hex; tx: Hex; key: string }
  | { kind: "skipped"; method: string; source: Hex; reason: "already" | "smoke" | "unknown" };

/** 원본 거래 하나를 메인넷에 옮긴다. 보낼 필요가 없으면 skipped */
export async function mirrorCall(call: SourceCall, target: TargetPort): Promise<MirrorEvent> {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: REGISTRY_ABI, data: call.input });
  } catch {
    return { kind: "skipped", method: call.input.slice(0, 10), source: call.hash, reason: "unknown" };
  }
  if (decoded.functionName === "registerAgent") {
    const [agent, policyHash] = decoded.args;
    if ((await target.policyHashOf(agent)).toLowerCase() === policyHash.toLowerCase()) {
      return { kind: "skipped", method: "registerAgent", source: call.hash, reason: "already" };
    }
    const tx = await target.registerAgent(agent, policyHash);
    return { kind: "sent", method: "registerAgent", source: call.hash, tx, key: agent };
  }
  if (decoded.functionName === "record") {
    const [orderHash, a, signature, payTxHash] = decoded.args;
    if (getAddress(a.to) === getAddress(SMOKE_PAYEE)) return { kind: "skipped", method: "record", source: call.hash, reason: "smoke" };
    if (await target.recorded(orderHash)) return { kind: "skipped", method: "record", source: call.hash, reason: "already" };
    const tx = await target.record([orderHash, a, signature, payTxHash]);
    return { kind: "sent", method: "record", source: call.hash, tx, key: orderHash };
  }
  return { kind: "skipped", method: decoded.functionName, source: call.hash, reason: "unknown" };
}

/** 어디까지 봤는지 (다음에 볼 블록). 파일 하나 */
export class MirrorCursor {
  constructor(private readonly path: string) {}
  get(): bigint | undefined {
    if (!existsSync(this.path)) return undefined;
    const v = (JSON.parse(readFileSync(this.path, "utf8")) as { next_block?: string }).next_block;
    return v ? BigInt(v) : undefined;
  }
  set(next: bigint): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ next_block: next.toString(), updated_at: new Date().toISOString() }) + "\n", { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

export interface PollDeps {
  source: SourcePort;
  target: TargetPort;
  cursor: MirrorCursor;
  /** 커서가 없을 때 처음 볼 블록 */
  startBlock: (latest: bigint) => bigint;
  /** 한 번에 getLogs로 묻는 블록 수 (HSK 테스트넷 공개 RPC는 1만 미만) */
  chunk?: bigint;
  /** 원본 쪽 이 블록 수만큼 뒤까지만 본다 (재정렬 대비) */
  lag?: bigint;
  onEvent?: (e: MirrorEvent) => void;
}

/**
 * 한 바퀴: 커서부터 최신까지 원본 거래를 오래된 순으로 옮긴다.
 * 한 구간이 다 끝나야 커서를 넘긴다 → 중간에 실패하면 다음 바퀴에 그 구간을 다시 본다 (이미 된 건은 건너뜀).
 */
export async function pollOnce(d: PollDeps): Promise<{ sent: number; skipped: number; next: bigint }> {
  const chunk = d.chunk ?? 4000n;
  const latest = (await d.source.latestBlock()) - (d.lag ?? 2n);
  let from = d.cursor.get() ?? d.startBlock(latest);
  let sent = 0;
  let skipped = 0;
  while (from <= latest) {
    const to = from + chunk - 1n < latest ? from + chunk - 1n : latest;
    for (const call of await d.source.calls(from, to)) {
      const e = await mirrorCall(call, d.target);
      if (e.kind === "sent") sent++;
      else skipped++;
      d.onEvent?.(e);
    }
    from = to + 1n;
    d.cursor.set(from);
  }
  return { sent, skipped, next: from };
}
