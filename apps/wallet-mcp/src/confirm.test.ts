import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KNOWN_USDC, MockHsp } from "@countersign/hsp";
import { createSigner } from "@countersign/signer";
import { HistoryStore, MemorySpendLedger, TaskStore } from "@countersign/wallet-core";
import { SELLER, agent, policy } from "@countersign/wallet-core/testkit";
import { describe, expect, it } from "vitest";
import { WalletService, type SignerPort } from "./service.js";

/** 결제 확정 / 확인 중 / 실패 구분 (11/27 리뷰 P1-4) */
const USDC = KNOWN_USDC[133]!;
const intent = { purpose: "p", max_amount: "0.10", seller: "profile-seller" };

function setup(hsp: MockHsp, balance = 100_000_000n) {
  const secret = randomBytes(32);
  const dir = mkdtempSync(join(tmpdir(), "cs-confirm-"));
  const tasks = new TaskStore(join(dir, "tasks"));
  const signer = createSigner({
    account: agent,
    policy,
    ticketSecret: secret,
    extras: (_o, i, agentId) => ({ task: tasks.extraFor((i as { task_id?: string }).task_id, agentId) }),
  });
  const port: SignerPort = { address: () => signer.handle({ op: "address" }), signPayment: (t, td) => signer.handle({ op: "sign_payment", ticket: t, typedData: td }) };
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
    hspMode: "mock",
    balances: { usdcBalance: async () => balance },
    pollIntervalMs: 0,
    pollTimeoutMs: 0,
  });
  return { w, history, tasks };
}

describe("결제 상태: 확정만 paid", () => {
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
