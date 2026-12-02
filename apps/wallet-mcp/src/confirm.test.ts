import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HspError, KNOWN_USDC, MockHsp, type ChainTransferReader } from "@countersign/hsp";
import { createSigner } from "@countersign/signer";
import { HistoryStore, MemorySpendLedger, TaskStore } from "@countersign/wallet-core";
import { SELLER, agent, policy } from "@countersign/wallet-core/testkit";
import { describe, expect, it } from "vitest";
import { WalletService, type SignerPort } from "./service.js";

/** 결제 확정 / 확인 중 / 실패 구분 (11/27 리뷰 P1-4) */
const USDC = KNOWN_USDC[133]!;
const intent = { purpose: "p", max_amount: "0.10", seller: "profile-seller" };

function setup(hsp: MockHsp, balance = 100_000_000n, opts: { hspMode?: "mock" | "mcp"; chain?: ChainTransferReader; evidence?: SignerPort["recordEvidence"] } = {}) {
  const secret = randomBytes(32);
  const dir = mkdtempSync(join(tmpdir(), "cs-confirm-"));
  const tasks = new TaskStore(join(dir, "tasks"));
  const signer = createSigner({
    account: agent,
    policy,
    ticketSecret: secret,
    extras: (_o, i, agentId) => ({ task: tasks.extraFor((i as { task_id?: string }).task_id, agentId) }),
  });
  const port: SignerPort = { address: () => signer.handle({ op: "address" }), signPayment: (t, td) => signer.handle({ op: "sign_payment", ticket: t, typedData: td }), ...(opts.evidence && { recordEvidence: opts.evidence }) };
  const history = new HistoryStore(join(dir, "h.jsonl"));
  const w = new WalletService({
    hsp,
    signer: port,
    policy,
    ticketSecret: secret,
    ledger: new MemorySpendLedger(),
    history,
    tasks,
    pause: () => ({ paused: false, at: 0 }),
    hspMode: opts.hspMode ?? "mock",
    ...(opts.chain && { chain: opts.chain }),
    balances: { usdcBalance: async () => balance },
    pollIntervalMs: 0,
    pollTimeoutMs: 0,
  });
  return { w, history, tasks };
}

describe("결제 상태: 확정만 paid", () => {
  it("모의로 맡긴 일은 실제 HSP 모드에서 배정하거나 결제하지 않고, 이유를 적어 끝낸다", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const { w, tasks } = setup(hsp, undefined, { hspMode: "mcp" });
    const simulated = tasks.create("모의 작업", 100_000n, 1, undefined, { paymentMode: "mock" });
    const live = tasks.create("HSP 작업", 100_000n, 2, undefined, { paymentMode: "hsp" });
    expect(w.nextTask().task?.id).toBe(live.id);
    expect(tasks.get(simulated.id)).toMatchObject({ status: "failed", note: expect.stringContaining("결제 모드가 바뀌어") });
    const order = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    expect(await w.payOrder({ order_ref: order.order_ref, intent: { ...intent, task_id: simulated.id } })).toMatchObject({ ok: false, code: "TASK_PAYMENT_MODE_CHANGED" });
  });

  it("확인 시간 안에 확정이 안 되면 confirming, 맡긴 일은 paid가 아님 → check_payment로 이어서 확정", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const { w, history, tasks } = setup(hsp);
    const task = tasks.create("x", 100_000n, 1);
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    const r = await w.payOrder({ order_ref: o.order_ref, intent: { ...intent, task_id: task.id } });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, hsp_status: "submitted" });
    expect(history.list(1)[0]).toMatchObject({ status: "confirming", payment_id: expect.any(String) });
    expect(tasks.get(task.id)!.status).toBe("working");

    // 같은 주문을 다시 pay_order 해도 다시 서명하지 않는다
    expect(await w.payOrder({ order_ref: o.order_ref, intent })).toMatchObject({ ok: false, code: "DUPLICATE" });

    const c1 = await w.checkPayment(o.order_ref);
    expect(c1, JSON.stringify(c1)).toMatchObject({ hsp_status: "payment-safe" });
    // 안전 확인이면 납품을 요청해도 된다고 알려 준다 (최종 확정은 지갑이 잇는다)
    expect((c1 as { next_action: string }).next_action).toContain("납품을 요청한다");
    expect(history.list(1)[0]!.status).toBe("confirming");
    expect(await w.checkPayment(o.order_ref)).toMatchObject({ ok: true, hsp_status: "payment-finalized" });
    const all = history.list(10);
    expect(all.filter((e) => e.order_ref === o.order_ref)).toHaveLength(2); // 결제 1건(갱신됨) + DUPLICATE 거절 1건
    expect(all.find((e) => e.order_ref === o.order_ref && e.status === "paid")).toBeTruthy();
    expect(tasks.get(task.id)!.status).toBe("paid");
  });

  it("reconcile: 확인 중인 결제를 모두 다시 조회해 확정을 반영한다 (서명은 다시 하지 않음)", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const { w, history } = setup(hsp);
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    await w.payOrder({ order_ref: o.order_ref, intent });
    expect(history.list(1)[0]!.status).toBe("confirming");
    await w.reconcile(); // payment-safe
    expect(history.list(1)[0]).toMatchObject({ status: "confirming", hsp_status: "payment-safe" });
    await w.reconcile(); // finalized
    expect(history.list(1)[0]).toMatchObject({ status: "paid", hsp_status: "payment-finalized" });
    expect(await w.reconcile()).toBe(0);
  });

  it("제출 뒤 조회가 끊기면 PAYMENT_UNCONFIRMED + confirming (failed로 쓰지 않음)", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const { w, history } = setup(hsp);
    hsp.queryPayment = async () => {
      throw new Error("network down");
    };
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    expect(await w.payOrder({ order_ref: o.order_ref, intent })).toMatchObject({ ok: false, code: "PAYMENT_UNCONFIRMED" });
    expect(history.list(1)[0]).toMatchObject({ status: "confirming", code: "PAYMENT_UNCONFIRMED" });
  });

  it("HSP가 서명을 받지 않으면(finalize 실패) failed: 돈이 나가지 않음", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const { w, history } = setup(hsp);
    hsp.finalizePayment = async () => {
      throw new Error("rejected");
    };
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    expect(await w.payOrder({ order_ref: o.order_ref, intent })).toMatchObject({ ok: false, code: "HSP_ERROR" });
    expect(history.list(1)[0]).toMatchObject({ status: "failed" });
  });

  it("잔액 확인: 체인 잔액이 모자라면 INSUFFICIENT_FUNDS, mock 결제로 이미 낸 금액도 뺀다", async () => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const { w } = setup(hsp, 150_000n); // 0.15 USDC
    const o1 = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    const r1 = await w.payOrder({ order_ref: o1.order_ref, intent });
    expect(r1.ok).toBe(true);
    const o2 = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    expect(await w.payOrder({ order_ref: o2.order_ref, intent })).toMatchObject({ code: "INSUFFICIENT_FUNDS" });
    const { w: broke } = setup(new MockHsp({ chainId: 133, token: USDC }), 0n);
    const h = (broke as unknown as { d: { hsp: MockHsp } }).d.hsp;
    const o3 = await h.createOrder({ pay_to: SELLER, amount: "1", chain_id: 133, token: USDC });
    expect(await broke.payOrder({ order_ref: o3.order_ref, intent })).toMatchObject({ code: "INSUFFICIENT_FUNDS" });
  });
});

describe("HSP 확정이 오지 않을 때 체인 finalized로 확인", () => {
  type R = Awaited<ReturnType<ChainTransferReader["transferFinality"]>>;
  async function safeThenHspError(chainResult: R, hspMode: "mock" | "mcp" = "mcp") {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const calls: unknown[][] = [];
    let hspBroken = false; // payment-safe 단계에서는 아직 체인 확정 전
    const chain: ChainTransferReader = { transferFinality: async (...a) => (calls.push(a), hspBroken ? chainResult : { state: "not_final" }) };
    const { w, history, tasks } = setup(hsp, 100_000_000n, { hspMode, chain });
    const task = tasks.create("x", 100_000n, 1);
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    await w.payOrder({ order_ref: o.order_ref, intent: { ...intent, task_id: task.id } });
    expect(await w.checkPayment(o.order_ref)).toMatchObject({ hsp_status: "payment-safe" });
    // HSP가 확정 대신 오류를 돌려주는 상황 (QA에서 본 30001·10003)
    hsp.queryPayment = async () => {
      throw new HspError("query_payment", "BAD_RESPONSE", "gateway code 30001: payment invalid");
    };
    hspBroken = true;
    calls.length = 0;
    const r = await w.checkPayment(o.order_ref);
    return { r, history, tasks, task, calls, o };
  }

  it("거래·수취인·토큰이 맞고 finalized 블록 안이면 paid, finality=chain, hsp_status는 HSP가 준 마지막 값 그대로", async () => {
    const { r, history, tasks, task, calls } = await safeThenHspError({ state: "finalized", value: 100_000n, from: agent.address, blockTime: 1 });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, hsp_status: "payment-safe" });
    expect(history.list(1)[0]).toMatchObject({ status: "paid", finality: "chain", hsp_status: "payment-safe" });
    expect(history.list(1)[0]!.events?.at(-1)?.stage).toBe("chain-finalized");
    expect(tasks.get(task.id)!.status).toBe("paid");
    // 수취인·토큰은 기록과 정책에서 넘긴다 (HSP 응답이 아니라)
    expect(calls[0]!.slice(2).map((x) => String(x).toLowerCase())).toEqual([USDC.toLowerCase(), SELLER.toLowerCase(), agent.address.toLowerCase()]);
  });

  it.each([
    ["아직 finalized 전", { state: "not_final" } as R],
    ["거래 실패", { state: "reverted" } as R],
    ["그 거래에 이 수취인으로 간 Transfer가 없음", { state: "no_transfer" } as R],
    ["체인에서 간 금액이 기록보다 적음", { state: "finalized", value: 99_999n, from: agent.address, blockTime: 1 } as R],
  ])("%s → paid로 바꾸지 않고 확인 중으로 둔다", async (_label, res) => {
    const { r, history } = await safeThenHspError(res);
    expect(r).toMatchObject({ ok: false, code: "PAYMENT_UNCONFIRMED" });
    expect(history.list(1)[0]).toMatchObject({ status: "confirming" });
    expect(history.list(1)[0]!.finality).toBeUndefined();
  });

  it("mock 모드에서는 체인을 보지 않는다 (가짜 tx_hash)", async () => {
    const { r, calls } = await safeThenHspError({ state: "finalized", value: 100_000n, from: agent.address, blockTime: 1 }, "mock");
    expect(r).toMatchObject({ ok: false, code: "PAYMENT_UNCONFIRMED" });
    expect(calls).toHaveLength(0);
  });
});

describe("HSP가 확정이라고 해도 체인과 대조한 뒤에만 paid, 그 뒤 증거 기록", () => {
  type R = Awaited<ReturnType<ChainTransferReader["transferFinality"]>>;
  async function hspFinalized(chainResult: R, evidence?: SignerPort["recordEvidence"]) {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const calls: unknown[][] = [];
    const chain: ChainTransferReader = { transferFinality: async (...a) => (calls.push(a), chainResult) };
    const s = setup(hsp, 100_000_000n, { hspMode: "mcp", chain, ...(evidence && { evidence }) });
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    await s.w.payOrder({ order_ref: o.order_ref, intent });
    await s.w.checkPayment(o.order_ref); // payment-safe
    const r = await s.w.checkPayment(o.order_ref); // HSP payment-finalized
    return { ...s, r, calls, o };
  }
  const good: R = { state: "finalized", value: 100_000n, from: agent.address, blockTime: 1, nonces: [] };

  it("체인 Transfer가 맞으면 paid + chain_verified, 증거 기록 거래를 내역에 붙인다", async () => {
    const asked: unknown[][] = [];
    const evidence: SignerPort["recordEvidence"] = async (...a) => (asked.push(a), { ok: true, op: "record_evidence", status: "done", tx_hash: `0x${"ab".repeat(32)}`, chain_id: 133, registry: SELLER });
    const { r, history } = await hspFinalized(good, evidence);
    // 안전 확인 단계에서 체인이 이미 finalized면 그때 paid가 된다 (어느 쪽이든 체인 대조를 거친다)
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    await new Promise((res) => setTimeout(res, 10));
    const e = history.list(1)[0]!;
    expect(e).toMatchObject({ status: "paid", chain_verified: true, evidence_tx: `0x${"ab".repeat(32)}`, evidence_chain_id: 133 });
    expect(asked).toHaveLength(1);
    expect(asked[0]![0]).toBe(e.order_hash);
    expect(asked[0]![1]).toBe(e.tx_hash);
  });

  it.each([
    ["거래에 이 수취인 Transfer가 없음", { state: "no_transfer" } as R],
    ["거래 실패", { state: "reverted" } as R],
    ["금액이 서명 금액과 다름", { ...good, value: 100_001n } as R],
  ])("%s → HSP 확정이어도 paid가 아니고 증거도 남기지 않는다", async (_l, res) => {
    const asked: unknown[] = [];
    const { r, history } = await hspFinalized(res, async (...a) => (asked.push(a), { ok: false, code: "EVIDENCE_FAILED", step: "evidence", reason: "x", next_action: "x" }));
    expect(r).toMatchObject({ ok: false, code: "PAYMENT_UNCONFIRMED", step: "chain" });
    expect(history.list(1)[0]).toMatchObject({ status: "confirming", code: "CHAIN_UNVERIFIED" });
    expect(asked).toHaveLength(0);
  });

  it("거래는 맞는데 finalized 전 → 확인 중(안전 확인과 같음), 납품 요청은 가능", async () => {
    const { r, history } = await hspFinalized({ state: "not_final", value: 100_000n, from: agent.address, blockTime: 1 });
    expect(r).toMatchObject({ ok: true, hsp_status: "payment-finalized" });
    expect((r as { next_action: string }).next_action).toContain("납품을 요청한다");
    expect(history.list(1)[0]).toMatchObject({ status: "confirming", code: "CHAIN_UNVERIFIED" });
  });

  it("증거 기록이 실패하면 이유만 적고 결제는 paid 그대로, reconcile이 다시 시도한다", async () => {
    let n = 0;
    const { history, w } = await hspFinalized(good, async () => (n++, { ok: false, code: "EVIDENCE_FAILED", step: "evidence", reason: "가스 부족", next_action: "x" }));
    await new Promise((res) => setTimeout(res, 10));
    expect(history.list(1)[0]).toMatchObject({ status: "paid", evidence_error: "가스 부족" });
    await w.reconcile(); // 5분 안에는 다시 보내지 않는다
    expect(n).toBe(1);
  });
});

describe("HSP 안전 확인 전이라도 체인에 블록이 쌓이면 납품 요청 가능", () => {
  it.each([
    [3, true],
    [2, false],
  ])("블록 %i개 → 납품 요청 안내 %s", async (confirmations, ok) => {
    const hsp = new MockHsp({ chainId: 133, token: USDC });
    const chain: ChainTransferReader = { transferFinality: async () => ({ state: "not_final", value: 100_000n, from: agent.address, blockTime: 1, confirmations }) };
    const { w, history } = setup(hsp, 100_000_000n, { hspMode: "mcp", chain });
    const o = await hsp.createOrder({ pay_to: SELLER, amount: "100000", chain_id: 133, token: USDC });
    const r = await w.payOrder({ order_ref: o.order_ref, intent });
    expect(r).toMatchObject({ ok: true, hsp_status: "submitted" });
    expect((r as { next_action: string }).next_action.includes("체인에 블록이 충분히")).toBe(ok);
    expect(history.list(1)[0]!.status).toBe("confirming");
    expect(history.list(1)[0]!.events?.some((e) => e.stage === "chain-included")).toBe(ok);
  });
});
