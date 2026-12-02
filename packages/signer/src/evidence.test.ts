import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChainTransferReader, TransferFinality } from "@countersign/hsp";
import { TWA_FIELDS, TWA_PRIMARY_TYPE, typedDataHash, type TwaTypedData } from "@countersign/wallet-core";
import { SELLER, USDC, agent, policy } from "@countersign/wallet-core/testkit";
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import { EvidenceDrafts, makeRecordEvidence, policyHash, type RegistryPort } from "./evidence.js";

const ORDER = `0x${"11".repeat(32)}` as Hex;
const PAY_TX = `0x${"22".repeat(32)}` as Hex;
const NONCE = `0x${"33".repeat(32)}` as Hex;
const REG = "0x00000000000000000000000000000000000000Ee" as Address;

async function draft() {
  const td: TwaTypedData = {
    domain: { name: "USD Coin", version: "2", chainId: 133, verifyingContract: USDC },
    primaryType: TWA_PRIMARY_TYPE,
    message: { from: agent.address, to: SELLER, value: 100_003n, validAfter: 0n, validBefore: 2_000_000_000n, nonce: NONCE },
  };
  const signature = await agent.signTypedData({ domain: td.domain, types: { [TWA_PRIMARY_TYPE]: TWA_FIELDS }, primaryType: TWA_PRIMARY_TYPE, message: td.message });
  const dir = mkdtempSync(join(tmpdir(), "cs-evidence-"));
  const drafts = new EvidenceDrafts(dir);
  drafts.saveSigned({ orderHash: ORDER, agentId: "a1", typedDataHash: typedDataHash(td), signature, td, policy });
  return { drafts, dir, td };
}

function fakeRegistry(opts: { recorded?: boolean; registered?: boolean; receipt?: boolean | undefined } = {}) {
  const sent: string[] = [];
  let recorded = opts.recorded ?? false;
  const reg: RegistryPort = {
    recorded: async () => recorded,
    policyHashOf: async () => (opts.registered === false ? `0x${"0".repeat(64)}` : `0x${"44".repeat(32)}`) as Hex,
    registerAgent: async (a, ph) => (sent.push(`register ${a} ${ph}`), `0x${"55".repeat(32)}` as Hex),
    record: async ({ orderHash, payTxHash }) => (sent.push(`record ${orderHash} ${payTxHash}`), (recorded = true), `0x${"66".repeat(32)}` as Hex),
    waitReceipt: async () => ("receipt" in opts ? opts.receipt : true),
  };
  return { reg, sent };
}

const chainOf = (r: TransferFinality, calls: unknown[][] = []): ChainTransferReader => ({ transferFinality: async (...a) => (calls.push(a), r) });
const fin = (over: Partial<Extract<TransferFinality, { state: "finalized" }>> = {}): TransferFinality => ({
  state: "finalized",
  value: 100_003n,
  from: agent.address,
  blockTime: 1,
  nonces: [NONCE],
  ...over,
});

describe("증거 기록 (record_evidence)", () => {
  it("서명 초안 + 체인 대조가 맞으면 레지스트리에 기록하고, 초안 파일은 0600", async () => {
    const { drafts, dir } = await draft();
    const { reg, sent } = fakeRegistry();
    const calls: unknown[][] = [];
    const record = makeRecordEvidence({ drafts, registry: reg, registryAddress: REG, chainId: 133, chain: chainOf(fin(), calls) });
    const r = await record(ORDER, PAY_TX);
    expect(r).toMatchObject({ ok: true, op: "record_evidence", status: "done", tx_hash: `0x${"66".repeat(32)}`, chain_id: 133 });
    expect(sent).toEqual([`record ${ORDER} ${PAY_TX}`]);
    // 대조 대상은 요청이 아니라 signer가 서명한 승인: 토큰·수취인·보낸 계정
    expect(calls[0]!.slice(1).map((x) => String(x).toLowerCase())).toEqual([PAY_TX, USDC.toLowerCase(), SELLER.toLowerCase(), agent.address.toLowerCase()]);
    expect(statSync(join(dir, `${ORDER}.json`)).mode & 0o777).toBe(0o600);
    // 같은 요청을 다시 받아도 새로 보내지 않는다
    expect(await record(ORDER, PAY_TX)).toMatchObject({ ok: true, status: "done" });
    expect(sent).toHaveLength(1);
  });

  it("처음 보는 에이전트는 정책 해시로 먼저 등록한다", async () => {
    const { drafts } = await draft();
    const { reg, sent } = fakeRegistry({ registered: false });
    const r = await makeRecordEvidence({ drafts, registry: reg, registryAddress: REG, chainId: 133, chain: chainOf(fin()) })(ORDER, PAY_TX);
    expect(r).toMatchObject({ ok: true });
    expect(sent).toEqual([`register ${agent.address} ${policyHash(policy)}`, `record ${ORDER} ${PAY_TX}`]);
  });

  it.each([
    ["signer가 서명하지 않은 주문", `0x${"99".repeat(32)}`, fin(), "서명한 주문이 아님"],
    ["결제 거래가 finalized 전", ORDER, { state: "not_final", value: 100_003n } as TransferFinality, "finalized 전"],
    ["거래 실패", ORDER, { state: "reverted" } as TransferFinality, "실패"],
    ["수취인·보낸 계정 Transfer 없음 (바꿔치기)", ORDER, { state: "no_transfer" } as TransferFinality, "Transfer가 없음"],
    ["금액이 서명 금액과 다름", ORDER, fin({ value: 100_000n }), "금액"],
    ["다른 승인(nonce)을 쓴 거래", ORDER, fin({ nonces: [`0x${"77".repeat(32)}`] }), "nonce"],
  ])("%s → 기록하지 않는다", async (_l, orderHash, chainRes, why) => {
    const { drafts } = await draft();
    const { reg, sent } = fakeRegistry();
    const r = await makeRecordEvidence({ drafts, registry: reg, registryAddress: REG, chainId: 133, chain: chainOf(chainRes) })(orderHash as Hex, PAY_TX);
    expect(r).toMatchObject({ ok: false, code: "EVIDENCE_FAILED" });
    expect((r as { reason: string }).reason).toContain(why);
    expect(sent).toHaveLength(0);
  });

  it("한 번 기록한 주문에 다른 결제 거래를 붙일 수 없다", async () => {
    const { drafts } = await draft();
    const { reg } = fakeRegistry();
    const record = makeRecordEvidence({ drafts, registry: reg, registryAddress: REG, chainId: 133, chain: chainOf(fin()) });
    await record(ORDER, PAY_TX);
    expect(await record(ORDER, `0x${"23".repeat(32)}`)).toMatchObject({ ok: false, reason: expect.stringContaining("다른 결제 거래") });
  });

  it("영수증이 늦으면 pending, 다음 요청에서 같은 거래를 확인한다 (다시 보내지 않음)", async () => {
    const { drafts } = await draft();
    const slow = fakeRegistry({ receipt: undefined });
    const r1 = await makeRecordEvidence({ drafts, registry: slow.reg, registryAddress: REG, chainId: 133, chain: chainOf(fin()) })(ORDER, PAY_TX);
    expect(r1).toMatchObject({ ok: true, status: "pending" });
    const later = fakeRegistry({ receipt: true, recorded: true });
    const r2 = await makeRecordEvidence({ drafts, registry: later.reg, registryAddress: REG, chainId: 133, chain: chainOf(fin()) })(ORDER, PAY_TX);
    expect(r2).toMatchObject({ ok: true, status: "done", tx_hash: `0x${"66".repeat(32)}` });
    expect(later.sent).toHaveLength(0);
  });
});
