import { randomBytes } from "node:crypto";
import { HspError, explorerUrl, type ChainTransferReader, type HspClient, type PrepareResult, type QueryResult } from "@countersign/hsp";
import type { SignerResponse } from "@countersign/signer";
import {
  approvalMatches,
  checkOrder,
  checkPrepared,
  checkSignature,
  describeChecks,
  parseTypedData,
  resolvePolicy,
  formatAmount,
  parseAmount,
  sameAddress,
  issueTicket,
  normalizeOrder,
  reject,
  summarizePolicy,
  taskSpent,
  verifyPayment,
  type ApprovalStore,
  type CheckExtras,
  type HistoryEntry,
  type Task,
  type TaskResult,
  TaskResultSchema,
  HistoryEntrySchema,
  type TaskStore,
  type HistoryStore,
  type Order,
  type PauseState,
  type Policy,
  type PolicyInput,
  type PolicySummary,
  type Rejection,
  type SpendLedger,
  type Ticket,
  type TwaTypedData,
} from "@countersign/wallet-core";
import type { Address, Hex } from "viem";
import { z } from "zod";

/**
 * 지갑 MCP 서버의 본체 (PROJECT.md §5.1). 키는 없다. 서명은 signer 프로세스에 티켓과 함께 부탁한다.
 * 에이전트가 준 값은 믿지 않는다: order_ref로 HSP에서 주문을 다시 가져오고, intent는 "상한"으로만 쓴다.
 * 정책 변경·키 내보내기·임의 서명 기능은 없다 (AGENTS.md 규칙 4, 6).
 */
export interface SignerPort {
  address(): Promise<SignerResponse>;
  signPayment(ticket: Ticket, typedData: unknown): Promise<SignerResponse>;
  /** 확정된 결제를 증거 레지스트리에 기록 (signer가 자기가 서명한 승인과 체인 거래를 다시 대조한 뒤 사용자 계정으로 보낸다) */
  recordEvidence?(orderHash: Hex, payTxHash: Hex): Promise<SignerResponse>;
}

export interface BalanceReader {
  /** 체인별 USDC 잔액 (최소 단위). 읽지 못하면 throw */
  usdcBalance(chainId: number, token: Address, owner: Address): Promise<bigint>;
}

export interface WalletDeps {
  hsp: HspClient;
  signer: SignerPort;
  /** 함수로 주면 결제할 때마다 다시 읽는다 */
  policy: PolicyInput;
  ticketSecret: Buffer;
  ledger: SpendLedger;
  history: HistoryStore;
  pause: () => PauseState;
  /** 사용자 결정 상태 (구매 승인 요청, 맡긴 일). 없으면 승인 요청을 만들지 않고 거절만 한다 */
  approvals?: ApprovalStore;
  tasks?: TaskStore;
  balances?: BalanceReader;
  /** HSP 확정이 오지 않을 때 체인 finalized를 직접 본다 (mock에서는 쓰지 않는다) */
  chain?: ChainTransferReader;
  /** "mock"이면 결과에 "돈은 움직이지 않음"을 같이 알린다 */
  hspMode: "mock" | "mcp";
  now?: () => number;
  /** query_payment 폴링 간격·한도 */
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  /** HSP 안전 확인 전이라도 체인에서 이 블록 수 이상 쌓인 거래(내용 대조 통과)는 납품 요청해도 된다고 알린다. 기본 3 */
  minConfirmations?: number;
  /** 맡긴 일에 알려 줄 에이전트·판매처: 이름 → 주소 (GET <주소>/ 에 고용·구매 방법). 지갑은 이 주소를 믿지 않는다: 결제는 늘 HSP 주문과 정책으로 판단 */
  shops?: Record<string, string>;
}

export const PayOrderInputSchema = z
  .object({
    order_ref: z.string().min(1).max(200),
    intent: z.unknown(),
  })
  .strict();

export interface PaySuccess {
  ok: true;
  order_ref: string;
  payment_id: string;
  /** payment-finalized가 아니면 판매자가 아직 납품하지 않을 수 있다 */
  hsp_status: QueryResult["status"];
  tx_hash?: string;
  amount: string;
  token: "USDC";
  pay_to: string;
  seller: string;
  chain_id: number;
  evidence: { order_hash: Hex; typed_data_hash: Hex };
  next_action: string;
  note?: string;
}

export type PayResult = PaySuccess | Rejection;

export class WalletService {
  private agentAddress: Address | undefined;
  private readonly now: () => number;
  /** 같은 순간에 두 결제가 일일 한도를 같이 통과하지 않게 한 번에 하나씩 */
  private busy: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: WalletDeps) {
    this.now = d.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** 에이전트 계정 주소 (signer에게 묻는다. 키는 모른다) */
  async account(): Promise<Address | Rejection> {
    if (this.agentAddress) return this.agentAddress;
    let r: SignerResponse;
    try {
      r = await this.d.signer.address();
    } catch {
      return reject("SIGNER_UNAVAILABLE", "signature", "signer 프로세스에 연결할 수 없음");
    }
    if (!r.ok || r.op !== "address") return reject("SIGNER_UNAVAILABLE", "signature", "signer가 주소를 주지 않음");
    this.agentAddress = r.address;
    return r.address;
  }

  async getPolicy(): Promise<PolicySummary> {
    const acct = await this.account();
    return summarizePolicy(this.pol(), this.d.ledger, this.d.pause(), this.now(), typeof acct === "string" ? acct : undefined);
  }

  async getBalance(): Promise<
    | {
        ok: true;
        account: Address;
        balances: { chain_id: number; token: "USDC"; balance?: string; error?: string }[];
        remaining_24h: string;
        per_tx_max: string;
        note?: string;
      }
    | Rejection
  > {
    const acct = await this.account();
    if (typeof acct !== "string") return acct;
    const policy = this.pol();
    const summary = summarizePolicy(policy, this.d.ledger, this.d.pause(), this.now(), acct);
    const balances = await Promise.all(
      [...policy.tokens].map(async ([chainId, token]) => {
        if (!this.d.balances) return { chain_id: chainId, token: "USDC" as const, error: "잔액 조회기가 없음" };
        try {
          const v = await this.d.balances.usdcBalance(chainId, token, acct);
          return { chain_id: chainId, token: "USDC" as const, balance: formatAmount(v) };
        } catch {
          return { chain_id: chainId, token: "USDC" as const, error: "RPC 조회 실패" };
        }
      }),
    );
    return {
      ok: true,
      account: acct,
      balances,
      remaining_24h: summary.remaining_24h,
      per_tx_max: summary.per_tx_max,
      ...(this.d.hspMode === "mock" && { note: "HSP mock 모드: 결제는 이 잔액을 쓰지 않는다 (돈이 움직이지 않음)" }),
    };
  }

  /**
   * 이 에이전트의 내역만 (11/27 리뷰 P2-5: 다른 에이전트의 결제 목적·금액·수취인·출금이 보이지 않게).
   * 확인 중(confirming)인 결제는 돌려주기 전에 HSP에 한 번 더 묻는다.
   */
  async getHistory(limit: number, who: string | Caller = "local"): Promise<HistoryEntry[]> {
    const c: Caller = typeof who === "string" ? { name: who } : who;
    const n = Math.min(Math.max(limit, 1), 100);
    const confirming = this.d.history.list(500).filter((e) => e.status === "confirming" && this.mine(e, c)).slice(0, 3);
    for (const e of confirming) await this.checkPayment(e.order_ref, c).catch(() => undefined);
    return this.d.history
      .list(2000)
      .filter((e) => this.mine(e, c))
      .slice(0, n);
  }

  /**
   * caller: 결제를 요청한 에이전트 연결 (내역·승인 요청에 남는다).
   * caller.paused: 사용자가 이 에이전트 하나만 멈췄는지 (결제마다 다시 묻는다)
   */
  payOrder(input: unknown, caller: string | Caller = "local"): Promise<PayResult> {
    const c: Caller = typeof caller === "string" ? { name: caller } : caller;
    const run = this.busy.then(() => this.payOrderInner(input, c));
    this.busy = run.catch(() => undefined);
    return run;
  }

  private async payOrderInner(input: unknown, who: Caller): Promise<PayResult> {
    const caller = who.name;
    const id = randomBytes(8).toString("hex");
    const parsedInput = PayOrderInputSchema.safeParse(input);
    if (!parsedInput.success) {
      return this.rejected(id, "?", reject("INVALID_INPUT", "input", "order_ref(문자열)와 intent가 필요함"));
    }
    const { order_ref: orderRef, intent } = parsedInput.data;
    const intentInfo = intentFields(intent);
    let policy: Policy;
    try {
      policy = this.pol();
    } catch {
      return this.rejected(id, orderRef, reject("POLICY_INVALID", "policy", "정책 파일을 읽을 수 없음"), intentInfo);
    }
    const ctx: CheckCtx = { intent, policy, caller, ...(who.id && { callerId: who.id }) };

    // 0. 사용자의 정지 스위치
    const pause = this.d.pause();
    if (pause.paused) return this.rejected(id, orderRef, reject("WALLET_PAUSED", "pause", "사용자가 결제를 정지함"), intentInfo, undefined, ctx);
    if (who.paused?.()) {
      return this.rejected(id, orderRef, reject("WALLET_PAUSED", "pause", `사용자가 이 에이전트(${caller})를 멈춤`), intentInfo, undefined, ctx);
    }

    const task = intentInfo.task_id ? this.d.tasks?.get(intentInfo.task_id) : undefined;
    const assignedTask = task && (!task.agent_id || task.agent_id === (who.id ?? "local")) ? task : undefined;
    if (assignedTask?.payment_mode && assignedTask.payment_mode !== this.paymentMode) {
      return this.rejected(id, orderRef, reject("TASK_PAYMENT_MODE_CHANGED", "policy", "일을 맡길 때 선택한 결제 모드와 지금 결제 모드가 달라요"), intentInfo, undefined, ctx);
    }

    const agent = await this.account();
    if (typeof agent !== "string") return this.rejected(id, orderRef, agent, intentInfo);
    ctx.agent = agent;

    // 1. 주문을 HSP에서 직접 다시 가져온다 (에이전트·판매자가 말한 금액·주소는 쓰지 않는다)
    let order: Order;
    try {
      order = normalizeOrder(await this.d.hsp.getOrder(orderRef));
    } catch (e) {
      return this.rejected(id, orderRef, hspRejection("get_order", e), intentInfo);
    }
    if (order.orderRef !== orderRef) {
      return this.rejected(id, orderRef, reject("TYPED_DATA_MISMATCH", "hsp", "HSP가 다른 주문을 돌려줌"), intentInfo, order, ctx);
    }
    ctx.order = order;
    // 맡긴 일로 받은 청구서는 그 일에 붙여 둔다 (상태는 바꾸지 않는다: 멈춘 일은 멈춘 채로)
    if (assignedTask) this.d.tasks!.update(assignedTask.id, { addOrder: orderRef }, this.now());

    // 2. 정책·의도 검사 (prepare 전에 한 번: 나쁜 주문이면 HSP에 서명 대상을 만들게 하지도 않는다)
    const extras = this.extras(orderRef, intentInfo.task_id, who.id);
    ctx.approved = approvalMatches(extras.approval, order);
    const pre = checkOrder(order, intent, policy, this.d.ledger, this.now(), extras);
    if (!pre.ok) {
      if (pre.code === "NEEDS_OWNER_APPROVAL") return this.needsApproval(id, orderRef, pre, intentInfo, order, ctx);
      return this.rejected(id, orderRef, pre, intentInfo, order, ctx);
    }
    if (pre.intent.task_id) this.d.tasks?.update(pre.intent.task_id, { status: "working", agent: caller, addOrder: orderRef }, this.now());

    // 2.5 잔액: 계정 USDC가 금액 이상인지 (가이드 §5). 모자라거나 확인할 수 없으면 HSP에 서명 대상을 만들게 하지도 않는다
    const funds = await this.checkFunds(agent, order);
    if (!funds.ok) return this.rejected(id, orderRef, funds, intentInfo, order, ctx);

    // 3. 서명 대상 받기 → 주문과 필드별 대조
    let typedData: unknown;
    let prepared: PrepareResult;
    try {
      prepared = await this.d.hsp.preparePayment(orderRef, agent, "eip3009");
      typedData = prepared.typed_data;
    } catch (e) {
      return this.rejected(id, orderRef, hspRejection("prepare_payment", e), intentInfo, order, ctx);
    }
    const t = this.now();
    const parsedTd = parseTypedData(typedData);
    if (parsedTd.ok) ctx.td = parsedTd.td;
    const v = verifyPayment({ order, intent, policy, ledger: this.d.ledger, typedData, agent, now: t, extras });
    if (!v.ok) return this.rejected(id, orderRef, v, intentInfo, order, ctx);
    // prepare_payment가 같이 돌려준 값(받는 주소·payer·잠긴 금액·가스 대납 여부)도 서명 대상과 같아야 한다
    const meta = checkPrepared({ ...prepared, gas_fee_advanced: order.gasFeeAdvanced }, v.td, agent, order.amount);
    if (!meta.ok) return this.rejected(id, orderRef, meta, intentInfo, order, ctx);

    // 4. 검증 티켓과 함께 signer에 서명 요청 (signer는 같은 검사를 처음부터 다시 한다)
    const ticket = issueTicket(this.d.ticketSecret, {
      typedDataHash: v.typedDataHash,
      order,
      intent: v.intent,
      now: t,
      ...(who.id && { agent: who.id }),
    });
    let signed: SignerResponse;
    try {
      signed = await this.d.signer.signPayment(ticket, typedData);
    } catch {
      return this.rejected(id, orderRef, reject("SIGNER_UNAVAILABLE", "signature", "signer 프로세스에 연결할 수 없음"), intentInfo, order, ctx);
    }
    if (!signed.ok) return this.rejected(id, orderRef, signed, intentInfo, order, ctx);
    if (signed.op !== "sign_payment" || signed.typedDataHash.toLowerCase() !== v.typedDataHash.toLowerCase()) {
      return this.rejected(id, orderRef, reject("SIGNATURE_INVALID", "signature", "signer 응답이 요청과 다름"), intentInfo, order, ctx);
    }
    const sigCheck = await checkSignature(v.td, signed.signature, agent);
    if (!sigCheck.ok) return this.rejected(id, orderRef, sigCheck, intentInfo, order, ctx);

    // 서명이 나간 순간부터 지출로 센다 (HSP 단계가 실패해도 같은 주문을 다시 서명하지 않는다, 오류 30043)
    this.d.ledger.record(order.orderRef, v.charged, t);
    const base = {
      seller: v.intent.seller,
      purpose: v.intent.purpose,
      amount: formatAmount(order.amount),
      ...(v.networkFee > 0n && { network_fee: formatAmount(v.networkFee) }),
      pay_to: order.payTo,
      chain_id: order.chainId,
      order_hash: v.orderHash,
      typed_data_hash: v.typedDataHash,
      checks: this.checks(ctx),
      agent: caller,
      ...(who.id && { agent_id: who.id }),
      ...(v.intent.task_id && { task_id: v.intent.task_id }),
      ...(v.intent.reason && { agent_reason: v.intent.reason }),
    };
    const events: { stage: string; at: number }[] = [{ stage: "signed", at: t }];

    // 5. HSP에 제출하고 완료까지 기다린다
    //    - finalize 전에 실패: 돈은 나가지 않았다 → failed
    //    - finalize 뒤(제출·조회)에 끊기거나 시간이 다 됨: 결과를 모른다 → confirming (같은 주문을 다시 결제하지 말고 check_payment로 이어서 확인)
    //    - HSP가 failed를 알림 → failed
    //    - payment-finalized만 paid (맡긴 일도 그때만 paid)
    let paymentId: string;
    let mandate: unknown;
    try {
      const fin = await this.d.hsp.finalizePayment(orderRef, signed.signature, prepared);
      paymentId = fin.payment_id;
      mandate = fin.payment_mandate_json;
    } catch (e) {
      const r = hspRejection("finalize", e);
      const next_action = "HSP가 서명을 받지 않아 돈은 나가지 않았다. 같은 주문은 다시 서명할 수 없으니 판매자에게 새 주문을 요청한다";
      this.d.history.append({ id, at: this.now(), order_ref: orderRef, status: "failed", ...base, events, code: r.code, step: r.step, reason: r.reason, next_action });
      return { ...r, next_action };
    }
    events.push({ stage: "finalized", at: this.now() });
    const pending: PendingPayment = { id, orderRef, paymentId, base, events, agent, order, v };
    let subTx: string | undefined;
    try {
      // payment_mandate_json을 손대지 않고 그대로 제출 (가이드 §7)
      subTx = (await this.d.hsp.submitPayment(paymentId, mandate)).tx_hash;
      events.push({ stage: "submitted", at: this.now() });
    } catch (e) {
      return this.unconfirmed(pending, hspRejection("submit", e).reason);
    }
    let q: QueryResult;
    try {
      // 체인에서 거래가 블록 몇 개 아래로 쌓이면 HSP 안전 확인을 기다리지 않고 돌려준다 (확정은 reconcile이 잇는다)
      const early = subTx && this.chainChecks ? () => this.chainSettled({ ...base, from: agent, tx_hash: subTx }) : undefined;
      q = await this.waitFinal(paymentId, events, orderRef, early);
    } catch (e) {
      return this.unconfirmed(pending, hspRejection("query", e).reason, subTx);
    }
    return this.settle(pending, q, subTx);
  }

  /** HSP 조회 결과로 내역·맡긴 일을 정리한다 (처음 결제와 check_payment 둘 다) */
  private async settle(p: PendingPayment, q: QueryResult, subTx?: string): Promise<PayResult> {
    const txHash = q.tx_hash ?? subTx;
    const common = {
      id: p.id,
      at: this.now(),
      order_ref: p.orderRef,
      kind: "payment" as const,
      ...p.base,
      from: p.agent,
      payment_id: p.paymentId,
      hsp_status: q.status,
      ...(txHash && { tx_hash: txHash }),
      ...(this.d.hspMode === "mock" ? { simulated: true } : txHash && { explorer_url: explorerUrl(p.order.chainId, "tx", txHash) }),
      events: p.events,
    };
    if (q.status === "failed") {
      const r = reject("HSP_ERROR", "hsp", "HSP가 결제 실패를 알림");
      const next_action = "HSP가 결제를 실패 처리했다. 같은 주문은 다시 결제하지 말고 판매자에게 새 주문을 요청한다";
      this.d.history.append({ ...common, status: "failed", code: r.code, step: r.step, reason: r.reason, next_action });
      return { ...r, next_action };
    }
    let finalized = q.status === "payment-finalized";
    // payment-safe: 안전 확인 블록 수까지 들어감 (판매자는 이때 납품해도 된다). 내역은 최종 확정(finalized) 때 paid
    let safe = q.status === "payment-safe";
    // HSP가 확정이라고 해도 그대로 믿지 않는다: 체인의 USDC Transfer(보낸 계정·수취인·토큰·금액)와 finalized 블록을 직접 대조한다
    let chainNote: { code: string; reason: string } | undefined;
    if (finalized && this.chainChecks) {
      const c = await this.chainCheck({ ...common, from: p.agent });
      if (!c.ok) {
        finalized = false;
        // 거래는 체인에 들어갔는데 finalized 전이면 안전 확인과 같다 (납품 요청 가능). 거래가 안 맞으면 확인 중으로 두고 알린다
        safe = c.included;
        chainNote = { code: "CHAIN_UNVERIFIED", reason: `HSP는 확정이라고 했지만 체인 대조가 아직 안 됨: ${c.reason}` };
      }
    }
    // HSP가 아직 안전 확인 전: 체인에서 거래 내용이 맞고 블록이 충분히 쌓였으면 안전 확인과 같이 다룬다 (판매처도 같은 기준으로 납품)
    if (!finalized && !safe && this.chainChecks && (await this.chainSettled({ ...common, from: p.agent }))) {
      safe = true;
      if (!p.events.some((x) => x.stage === "chain-included")) p.events.push({ stage: "chain-included", at: this.now() });
    }
    this.d.history.append({ ...common, status: finalized ? "paid" : "confirming", ...(finalized && this.chainChecks && { chain_verified: true }), ...chainNote });
    if (finalized) void this.recordEvidence(p.id);
    if (chainNote && !safe) {
      return reject("PAYMENT_UNCONFIRMED", "chain", chainNote.reason);
    }
    // 진행 중인 일만 paid로 (나중에 확정된 결제가 사용자가 멈추거나 취소한 일, 이미 끝난 일을 되살리지 않게)
    if (finalized && p.base.task_id) {
      const t = this.d.tasks?.get(p.base.task_id);
      if (t && (t.status === "open" || t.status === "working")) this.d.tasks!.update(t.id, { status: "paid" }, this.now());
    }
    return {
      ok: true,
      order_ref: p.orderRef,
      payment_id: p.paymentId,
      hsp_status: q.status,
      ...(txHash && { tx_hash: txHash }),
      amount: p.base.amount,
      token: "USDC",
      pay_to: p.order.payTo,
      seller: p.base.seller,
      chain_id: p.order.chainId,
      evidence: { order_hash: p.v.orderHash, typed_data_hash: p.v.typedDataHash },
      next_action: finalized
        ? "판매자에게 order_ref와 payment_id를 보내 납품을 요청한다"
        : safe
          ? "결제가 안전 확인(HSP payment-safe 또는 체인에 블록이 충분히 쌓임)까지 됐다. 판매자에게 order_ref와 payment_id를 보내 납품을 요청한다. 최종 확정은 지갑이 따로 확인한다 (같은 주문을 다시 결제하지 않는다)"
          : "결제가 아직 확정 전이다 (확인 중). 같은 주문을 다시 결제하지 말고, 잠시 뒤 check_payment로 확정을 확인한 다음 납품을 요청한다",
      ...(this.d.hspMode === "mock" && { note: "HSP mock 결제: 실제 돈은 움직이지 않았고 tx_hash는 가짜다" }),
    };
  }

  /** 제출·조회가 끊김: 돈이 나갔는지 모른다 → confirming으로 남기고 이어서 확인하게 한다 */
  private unconfirmed(p: PendingPayment, why: string, subTx?: string): Rejection {
    this.d.history.append({
      id: p.id,
      at: this.now(),
      order_ref: p.orderRef,
      kind: "payment",
      status: "confirming",
      ...p.base,
      from: p.agent,
      payment_id: p.paymentId,
      ...(subTx && { tx_hash: subTx }),
      ...(this.d.hspMode === "mock" && { simulated: true }),
      events: p.events,
      code: "PAYMENT_UNCONFIRMED",
      reason: why.slice(0, 300),
    });
    return { ...reject("PAYMENT_UNCONFIRMED", "hsp", why.slice(0, 300)) };
  }

  /**
   * 확인 중인 결제를 다시 조회한다 (에이전트 check_payment, 내역 조회 때).
   * 같은 주문을 다시 서명하지 않는다: 이미 받은 payment_id로 HSP에 묻기만 한다.
   */
  async checkPayment(orderRef: string, who: string | Caller = "local"): Promise<PayResult | { ok: false; code: "INVALID_INPUT"; reason: string }> {
    const c: Caller = typeof who === "string" ? { name: who } : who;
    const entry = this.d.history
      .list(500)
      .find((e) => e.order_ref === orderRef && !!e.payment_id && e.kind !== "withdraw" && this.mine(e, c));
    if (!entry || !entry.payment_id) return { ok: false, code: "INVALID_INPUT", reason: "이 주문의 결제 기록이 없음" };
    if (entry.status !== "confirming") {
      return entry.status === "paid"
        ? { ok: true, order_ref: orderRef, payment_id: entry.payment_id, hsp_status: (entry.hsp_status ?? "payment-finalized") as QueryResult["status"], ...(entry.tx_hash && { tx_hash: entry.tx_hash }), amount: entry.amount ?? "", token: "USDC", pay_to: entry.pay_to ?? "", seller: entry.seller ?? "", chain_id: entry.chain_id ?? 0, evidence: { order_hash: (entry.order_hash ?? "0x") as Hex, typed_data_hash: (entry.typed_data_hash ?? "0x") as Hex }, next_action: "이미 확정된 결제다. 판매자에게 납품을 요청한다" }
        : { ok: false, code: "INVALID_INPUT", reason: `이미 끝난 결제 (${entry.status})` };
    }
    let q: QueryResult;
    try {
      q = await this.d.hsp.queryPayment(entry.payment_id, orderRef);
    } catch (e) {
      // HSP가 확정 대신 오류(예: 30001·10003)를 돌려준다: 체인에서 확정됐으면 그걸로 끝낸다
      const viaChain = await this.chainFinalized(entry, c);
      if (viaChain) return viaChain;
      return reject("PAYMENT_UNCONFIRMED", "hsp", hspRejection("query", e).reason);
    }
    if (q.status === "payment-safe") {
      const viaChain = await this.chainFinalized({ ...entry, hsp_status: q.status }, c);
      if (viaChain) return viaChain;
    }
    if (!entry.events?.some((x) => x.stage === q.status)) entry.events = [...(entry.events ?? []), { stage: q.status, at: this.now() }];
    // 옛 확인 중 기록의 시각·오류 표시는 버리고 결제 정보만 이어 간다
    const { id, payment_id, at: _at, status: _st, code: _code, reason: _reason, next_action: _next, step: _step, ...rest } = entry;
    return this.settle(
      {
        id,
        orderRef,
        paymentId: payment_id,
        base: rest as PendingPayment["base"],
        events: entry.events ?? [],
        agent: (entry.from ?? "0x") as Address,
        order: { orderRef, payTo: (entry.pay_to ?? "0x") as Address, amount: 0n, chainId: entry.chain_id ?? 0, token: "0x" as Address, expiresAt: 0 },
        v: { orderHash: (entry.order_hash ?? "0x") as Hex, typedDataHash: (entry.typed_data_hash ?? "0x") as Hex },
      },
      q,
      entry.tx_hash,
    );
  }

  /**
   * HSP가 payment-finalized를 주지 못하는 결제를 체인으로 확인한다. hsp_status는 HSP가 마지막으로 준 값 그대로 두고
   * finality: "chain"을 적는다 (HSP 확정이라고 말하지 않는다). 거래·수취인·토큰·금액이 기록과 맞을 때만 paid.
   */
  private async chainFinalized(entry: HistoryEntry, _c: Caller): Promise<PaySuccess | undefined> {
    if (!this.chainChecks) return undefined;
    const c = await this.chainCheck(entry);
    if (!c.ok) return undefined;
    const events = [...(entry.events ?? []), { stage: "chain-finalized", at: this.now() }];
    const { at: _at, status: _st, code: _code, reason: _reason, next_action: _next, step: _step, ...rest } = entry;
    this.d.history.append({ ...rest, at: this.now(), status: "paid", finality: "chain", chain_verified: true, events });
    void this.recordEvidence(entry.id);
    if (entry.task_id) {
      const t = this.d.tasks?.get(entry.task_id);
      if (t && (t.status === "open" || t.status === "working")) this.d.tasks!.update(t.id, { status: "paid" }, this.now());
    }
    return {
      ok: true,
      order_ref: entry.order_ref,
      payment_id: entry.payment_id!,
      hsp_status: (entry.hsp_status ?? "payment-safe") as QueryResult["status"],
      tx_hash: entry.tx_hash,
      amount: entry.amount!,
      token: "USDC",
      pay_to: entry.pay_to!,
      seller: entry.seller ?? "",
      chain_id: entry.chain_id!,
      evidence: { order_hash: (entry.order_hash ?? "0x") as Hex, typed_data_hash: (entry.typed_data_hash ?? "0x") as Hex },
      next_action: "체인에서 최종 확정됐다 (HSP 확정 응답은 오지 않음). 판매자에게 order_ref와 payment_id를 보내 납품을 요청한다",
    };
  }

  /** 실제 HSP 모드이고 체인 조회기가 있으면 결제를 체인과 대조한다 (mock의 tx_hash는 가짜라 보지 않는다) */
  private get chainChecks(): boolean {
    return this.d.hspMode !== "mock" && !!this.d.chain;
  }

  /**
   * 결제 기록 ↔ 체인 대조. 이 체인 USDC(정책의 토큰)의 Transfer가 보낸 계정(from) → 수취인(pay_to)이고,
   * 금액이 실제로 서명한 금액(상품 가격 + 네트워크 수수료)과 정확히 같고, 거래가 성공해 finalized 블록 안에 있어야 ok.
   * included: finalized 전이지만 거래 내용은 맞음 (안전 확인 단계와 같다)
   */
  /** 체인에서 거래 내용이 맞고 minConfirmations 블록 이상 쌓였는지 (finalized면 당연히 참) */
  private async chainSettled(e: Pick<HistoryEntry, "chain_id" | "tx_hash" | "pay_to" | "from" | "amount" | "network_fee">): Promise<boolean> {
    const c = await this.chainCheck(e);
    return c.ok || (c.included && (c.confirmations ?? 0) >= (this.d.minConfirmations ?? 3));
  }

  private async chainCheck(e: Pick<HistoryEntry, "chain_id" | "tx_hash" | "pay_to" | "from" | "amount" | "network_fee">): Promise<{ ok: true } | { ok: false; included: boolean; reason: string; confirmations?: number }> {
    const no = (reason: string, included = false, confirmations?: number) => ({ ok: false as const, included, reason, ...(confirmations !== undefined && { confirmations }) });
    if (!this.d.chain) return no("체인 조회기 없음");
    if (!e.tx_hash || !e.from || !e.pay_to || !e.chain_id || !e.amount) return no("거래 해시·주소·금액 기록이 없음");
    const token = this.pol().tokens.get(e.chain_id);
    if (!token) return no("정책에 이 체인 토큰이 없음");
    const expected = parseAmount(e.amount) + (e.network_fee ? parseAmount(e.network_fee) : 0n);
    let r: Awaited<ReturnType<ChainTransferReader["transferFinality"]>>;
    try {
      r = await this.d.chain.transferFinality(e.chain_id, e.tx_hash as Hex, token, e.pay_to as Address, e.from as Address);
    } catch {
      return no("체인 조회 실패");
    }
    if (r.state === "reverted") return no("체인에서 실패한 거래");
    if (r.state === "no_transfer") return no("그 거래에 이 계정 → 수취인 USDC Transfer가 없음");
    if (r.value !== undefined && r.value !== expected) return no(`체인 금액 ${r.value}이 서명 금액 ${expected}과 다름`);
    if (r.state === "not_final") return no("거래는 들어갔지만 아직 finalized 블록 전", r.value === expected, r.confirmations);
    return { ok: true };
  }

  /** 증거 기록을 다시 시도하지 않을 간격 (실패한 기록, 초) */
  private readonly evidenceTried = new Map<string, number>();

  /**
   * 확정(paid)된 결제를 HSK 테스트넷 EvidenceRegistry에 기록한다. 기다리지 않는다 (에이전트 응답을 막지 않음).
   * signer가 자기가 서명한 승인과 체인 거래를 다시 대조한 뒤에만 보낸다. 이미 기록됐으면 그 거래를 돌려받는다.
   */
  async recordEvidence(historyId: string): Promise<void> {
    if (!this.chainChecks || !this.d.signer.recordEvidence) return;
    const find = () => this.d.history.list(2000).find((x) => x.id === historyId);
    const e = find();
    if (!e || e.status !== "paid" || e.evidence_tx || !e.order_hash || !e.tx_hash || e.simulated) return;
    const t = this.now();
    const last = this.evidenceTried.get(historyId);
    if (last !== undefined && t - last < 300) return;
    this.evidenceTried.set(historyId, t);
    let r: SignerResponse;
    try {
      r = await this.d.signer.recordEvidence(e.order_hash as Hex, e.tx_hash as Hex);
    } catch {
      return;
    }
    const now = find();
    if (!now) return;
    if (!r.ok || r.op !== "record_evidence") {
      const why = !r.ok ? r.reason : "signer가 증거 기록 결과를 주지 않음";
      if (now.evidence_error !== why) this.d.history.append({ ...now, evidence_error: why.slice(0, 300) });
      return;
    }
    if (r.status !== "done") return; // 보냈는데 영수증 전: 다음 확인 때 같은 거래를 다시 확인한다
    const { evidence_error: _drop, ...rest } = now;
    this.d.history.append({
      ...rest,
      evidence_tx: r.tx_hash,
      evidence_chain_id: r.chain_id,
      ...(explorerUrl(r.chain_id, "tx", r.tx_hash) && { evidence_url: explorerUrl(r.chain_id, "tx", r.tx_hash) }),
    });
    this.evidenceTried.delete(historyId);
  }

  /**
   * 납품 확인서를 결제 내역에 붙인다 (판매자 /deliver 응답의 receipt). 결제가 끝난(paid·confirming) 자기 주문에만.
   * 확인서는 표시용이다: 금액·주소 판단에는 쓰지 않는다.
   */
  attachReceipt(orderRef: string, receipt: unknown, who: string | Caller = "local") {
    const c: Caller = typeof who === "string" ? { name: who } : who;
    const entry = this.d.history
      .list(500)
      .find((e) => e.order_ref === orderRef && this.mine(e, c) && (e.status === "paid" || e.status === "confirming") && e.kind !== "withdraw");
    if (!entry) return reject("INVALID_INPUT", "input", "이 주문의 결제 내역이 없음 (결제가 끝난 자기 주문에만 붙일 수 있음)");
    const p = HistoryEntrySchema.shape.receipt.unwrap().safeParse(receipt);
    if (!p.success) return reject("INVALID_INPUT", "input", "receipt 형식: {title, kind, lines:[{label,value}], confirmation, url?}");
    this.d.history.append({ ...entry, receipt: p.data });
    return { ok: true as const, history_id: entry.id };
  }

  /** 이 에이전트의 내역인지 (원격 연결 id, 로컬은 "local") */
  /**
   * 확인 중인 결제를 모두 다시 조회해 확정·실패를 반영한다 (원격 지갑 서버가 주기적으로 부른다).
   * 서명은 하지 않는다: 이미 받은 payment_id로 HSP에 묻기만 한다.
   */
  async reconcile(limit = 20): Promise<number> {
    const confirming = this.d.history.list(2000).filter((e) => e.status === "confirming" && e.kind !== "withdraw" && !!e.payment_id).slice(0, limit);
    let n = 0;
    for (const e of confirming) {
      const r = await this.checkPayment(e.order_ref, { name: e.agent ?? "local", ...(e.agent_id && { id: e.agent_id }) }).catch(() => undefined);
      if (r) n++;
    }
    // 확정됐는데 증거 기록이 아직 없는 결제 (signer가 꺼져 있었거나 HSK 테스트넷 거래가 늦은 경우): 최근 이틀 것만, 한 번에 5건
    if (this.chainChecks) {
      const since = this.now() - 2 * 86_400;
      const missing = this.d.history
        .list(2000)
        .filter((e) => e.status === "paid" && e.kind !== "withdraw" && !e.simulated && !e.evidence_tx && !!e.order_hash && !!e.tx_hash && e.at >= since)
        // 증거 기록 기능 전에 서명한 결제는 signer에 초안이 없다 (다시 해도 안 됨), 방금 시도한 것도 건너뛴다
        .filter((e) => !e.evidence_error?.includes("서명한 주문이 아님") && this.now() - (this.evidenceTried.get(e.id) ?? 0) >= 300)
        .slice(0, 5);
      for (const e of missing) await this.recordEvidence(e.id).catch(() => undefined);
    }
    return n;
  }

  private mine(e: HistoryEntry, c: Caller): boolean {
    const me = c.id ?? "local";
    return (e.agent_id ?? "local") === me;
  }

  private extras(orderRef: string, taskId: string | undefined, agentId: string | undefined): CheckExtras {
    return {
      approval: this.d.approvals?.approvalFor(orderRef, agentId ?? "local"),
      task: (() => {
        const t = this.d.tasks?.extraFor(taskId, agentId ?? "local");
        return t ? { ...t, spent: taskSpent(this.d.history, t.id) } : undefined;
      })(),
    };
  }

  /** 처음 보는 판매자 등: 사용자 앱에 구매 요청을 만들고(이미 있으면 그대로) 에이전트에게 기다리라고 알린다 */
  private needsApproval(
    id: string,
    orderRef: string,
    r: Rejection,
    intent: IntentInfo,
    order: Order,
    ctx: CheckCtx,
  ): Rejection {
    const store = this.d.approvals;
    if (!store) return this.rejected(id, orderRef, r, intent, order, ctx);
    const existing = store.forOrder(orderRef, ctx.callerId ?? "local");
    if (existing?.status === "rejected") {
      return this.rejected(id, orderRef, { ...reject("OWNER_REJECTED", "policy", "사용자가 이 주문을 거절함"), request_id: existing.id }, intent, order, ctx);
    }
    const req =
      existing ??
      store.ensure({
        order,
        reason: /모든 결제/.test(r.reason) ? "every_payment" : "unknown_seller",
        seller: intent.seller ?? "?",
        purpose: intent.purpose ?? "",
        ...(intent.task_id && { taskId: intent.task_id }),
        agent: ctx.caller,
        ...(ctx.callerId && { agentId: ctx.callerId }),
        ...(intent.agent_reason && { agentReason: intent.agent_reason }),
        now: this.now(),
      });
    return this.rejected(id, orderRef, { ...r, request_id: req.id }, intent, order, ctx);
  }

  /**
   * 이 계정에서 쓸 수 있는 USDC ≥ 주문 금액인지. HSP mock이면 체인에서 돈이 빠지지 않으므로,
   * 이 계정이 mock으로 이미 낸 금액(결제 완료·확인 중)을 체인 잔액에서 빼고 본다.
   */
  private async checkFunds(agent: Address, order: Order): Promise<{ ok: true } | Rejection> {
    if (!this.d.balances) return reject("BALANCE_UNAVAILABLE", "policy", "잔액 조회기가 없어 잔액을 확인할 수 없음");
    let bal: bigint;
    try {
      bal = await this.d.balances.usdcBalance(order.chainId, order.token, agent);
    } catch {
      return reject("BALANCE_UNAVAILABLE", "policy", "잔액을 확인할 수 없음 (RPC 실패)");
    }
    let simulated = 0n;
    if (this.d.hspMode === "mock") {
      for (const e of this.d.history.list(5000)) {
        if (e.simulated && e.amount && e.from && sameAddress(e.from, agent) && (e.status === "paid" || e.status === "confirming")) simulated += parseAmount(e.amount);
      }
    }
    const available = bal > simulated ? bal - simulated : 0n;
    if (available < order.amount) {
      return reject(
        "INSUFFICIENT_FUNDS",
        "policy",
        `잔액 부족: 필요 ${formatAmount(order.amount)} USDC, 쓸 수 있는 금액 ${formatAmount(available)} USDC${this.d.hspMode === "mock" ? ` (체인 잔액 ${formatAmount(bal)} − 모의 결제 ${formatAmount(simulated)})` : ""}`,
      );
    }
    return { ok: true };
  }

  /** 에이전트용: 사용자가 맡긴 일 하나를 받아 간다 (가장 오래된 대기 일) */
  nextTask(who: string | Caller = "local"): {
    task: Pick<Task, "id" | "text" | "max_amount"> | null;
    resume?: {
      approved_orders: { order_ref: string; seller: string; amount: string; purpose: string }[];
      rejected_orders: { order_ref: string; seller: string; amount: string; purpose: string }[];
    };
    how_to?: string;
  } {
    const c: Caller = typeof who === "string" ? { name: who } : who;
    const me = c.id ?? "local";
    const store = this.d.tasks;
    if (!store) return { task: null };
    // 사용자가 이 에이전트의 규칙을 확인하기 전에는 일을 주지 않는다
    try {
      if (this.pol().unconfirmed) return { task: null, how_to: "사용자가 아직 이 에이전트의 규칙(한도·판매자)을 확인하지 않아 맡긴 일을 줄 수 없음" };
    } catch {
      return { task: null };
    }
    // 맡길 때의 결제 모드와 지금 지갑의 결제 모드가 다르면 조용히 남겨 두지 않고 이유를 적어 끝낸다 (앱 홈에 '못 끝냈어요 · 이유')
    const modeName = { mock: "모의 결제", hsp: "HSP 결제" } as const;
    for (const x of store.list()) {
      if (x.status !== "open" || !x.payment_mode || x.payment_mode === this.paymentMode || (x.agent_id && x.agent_id !== me)) continue;
      store.update(
        x.id,
        { status: "failed", note: `결제 모드가 바뀌어 시작하지 않았어요 (맡길 때 ${modeName[x.payment_mode]}, 지금 지갑 ${modeName[this.paymentMode]}) · 다시 맡겨 주세요` },
        this.now(),
      );
    }
    const t = store.nextOpen(me, this.paymentMode);
    if (t) {
      store.update(t.id, { status: "working", agent: c.name }, this.now());
      return { task: { id: t.id, text: t.text, max_amount: t.max_amount }, how_to: TASK_HOW_TO(t.id, t.max_amount, this.d.shops) };
    }
    // 이어서 하기: 사용자 승인을 기다리다 멈춘 일 (승인은 났는데 아직 결제 안 한 주문이 있는 진행 중 일). 1분 넘게 손대지 않은 것만
    const paid = new Set(this.d.history.list(2000).filter((e) => e.status === "paid" || e.status === "confirming").map((e) => e.order_ref));
    // 사용자가 결정한(승인·거절) 요청 중, 일을 마지막으로 손댄 뒤에 결정된 것
    const decided = [...(this.d.approvals?.list("approved") ?? []), ...(this.d.approvals?.list("rejected") ?? [])].filter(
      (q) => (q.agent_id ?? "local") === me && q.task_id && !paid.has(q.order_ref),
    );
    const r = store
      .list()
      .filter((x) => (x.agent_id ?? me) === me && (!x.payment_mode || x.payment_mode === this.paymentMode) && (x.status === "working" || x.status === "paid") && this.now() - x.updated_at > 60)
      .find((x) => decided.some((q) => q.task_id === x.id && (q.decided_at ?? 0) >= x.updated_at - 60));
    if (!r) return { task: null };
    store.update(r.id, { agent: c.name }, this.now());
    const mine = decided.filter((q) => q.task_id === r.id);
    const pick = (q: (typeof mine)[number]) => ({ order_ref: q.order_ref, seller: q.seller, amount: q.amount, purpose: q.purpose });
    const approvedOrders = mine.filter((q) => q.status === "approved").map(pick);
    const rejectedOrders = mine.filter((q) => q.status === "rejected").map(pick);
    return {
      task: { id: r.id, text: r.text, max_amount: r.max_amount },
      resume: { approved_orders: approvedOrders, rejected_orders: rejectedOrders },
      how_to:
        `RESUME: the owner decided on orders you were waiting for: ${approvedOrders.length} approved, ${rejectedOrders.length} rejected. ` +
        `Pay each approved order_ref again with the same intent (task_id "${r.id}"). Do not pay rejected ones: find another option or report it in finish_task. ` +
        "Then continue from where you stopped (deliver, attach_receipt, remaining purchases) and finish_task. " +
        TASK_HOW_TO(r.id, r.max_amount, this.d.shops),
    };
  }

  /** 에이전트용: 맡긴 일 결과 보고. 상태 말고는 아무것도 바꾸지 못한다 */
  finishTask(taskId: string, status: "done" | "failed", note: string, who: string | Caller = "local", result?: unknown) {
    const c: Caller = typeof who === "string" ? { name: who } : who;
    const caller = c.name;
    const store = this.d.tasks;
    const t = store?.get(taskId);
    if (!store || !t || (t.agent_id && t.agent_id !== (c.id ?? "local"))) {
      return reject("INVALID_INPUT", "input", `맡긴 일 ${taskId}이 없음`);
    }
    if (t.status === "paused") return reject("TASK_PAUSED", "input", "사용자가 멈춘 일이라 끝낼 수 없음 (다시 켜지면 이어서)");
    if (t.status === "cancelled") return reject("INVALID_INPUT", "input", "사용자가 그만둔 일");
    let parsed: TaskResult | undefined;
    if (result !== undefined) {
      const p = TaskResultSchema.safeParse(result);
      if (!p.success) return reject("INVALID_INPUT", "input", `result 형식이 맞지 않음: ${p.error.issues[0]?.path.join(".") ?? ""}`);
      parsed = p.data;
      // 고른 항목의 결제 주문 → 지갑 내역 id (앱이 결과 카드에서 영수증으로 이어 간다). 에이전트가 적은 id는 쓰지 않는다
      const mine = this.d.history.list(500).filter((e) => this.mine(e, c) && e.kind !== "withdraw" && e.status !== "rejected");
      for (const pick of parsed.picks ?? []) {
        const ref = pick.chosen.order_ref;
        const { history_id: _ignored, ...rest } = pick.chosen;
        const hit = ref ? mine.find((e) => e.order_ref === ref) : undefined;
        pick.chosen = { ...rest, ...(hit && { history_id: hit.id }) };
      }
      for (const d of parsed.data ?? []) {
        const { history_id: _ignored, ...rest } = d;
        const hit = d.order_ref ? mine.find((e) => e.order_ref === d.order_ref) : undefined;
        Object.assign(d, rest, { history_id: hit?.id });
        if (!hit) delete d.history_id;
      }
    }
    const next = store.update(taskId, { status, note: note.slice(0, 1000), agent: caller, ...(parsed && { result: parsed }) }, this.now())!;
    return { ok: true as const, task: { id: next.id, status: next.status } };
  }

  private pol(): Policy {
    return resolvePolicy(this.d.policy);
  }

  private get paymentMode(): "mock" | "hsp" {
    return this.d.hspMode === "mock" ? "mock" : "hsp";
  }

  private async waitFinal(paymentId: string, events: { stage: string; at: number }[], orderRefOf: string, early?: () => Promise<boolean>): Promise<QueryResult> {
    const interval = this.d.pollIntervalMs ?? 2000;
    // 에이전트 CLI의 도구 시간 제한(보통 60초) 안에 답하게 짧게. 넘으면 확인 중으로 돌려주고 check_payment·reconcile이 잇는다
    const deadline = Date.now() + (this.d.pollTimeoutMs ?? 40_000);
    const seen = (status: string) => {
      if (!events.some((e) => e.stage === status)) events.push({ stage: status, at: this.now() });
    };
    let q = await this.d.hsp.queryPayment(paymentId, orderRefOf);
    seen(q.status);
    // 최종 확정(finalized)은 체인에 따라 십몇 분 걸린다: 시간 안에 안 되면 그때 상태(안전 확인 등)로 돌려주고, 확정은 reconcile이 잇는다
    while (q.status !== "payment-finalized" && q.status !== "failed" && Date.now() < deadline) {
      if (q.status !== "payment-safe" && early && (await early())) break;
      if (interval > 0) await new Promise((r) => setTimeout(r, interval));
      q = await this.d.hsp.queryPayment(paymentId, orderRefOf);
      seen(q.status);
    }
    return q;
  }

  private checks(ctx: CheckCtx) {
    const { caller: _c, callerId: _i, ...rest } = ctx;
    return describeChecks({ now: this.now(), ...rest });
  }

  private rejected(
    id: string,
    orderRef: string,
    r: Rejection,
    intent: IntentInfo = {},
    order?: Order,
    ctx?: CheckCtx,
  ): Rejection {
    this.d.history.append({
      id,
      at: this.now(),
      order_ref: orderRef,
      status: r.code === "NEEDS_OWNER_APPROVAL" ? "pending" : "rejected",
      ...intent,
      ...(ctx && { agent: ctx.caller }),
      ...(ctx?.callerId && { agent_id: ctx.callerId }),
      ...(r.request_id && { request_id: r.request_id }),
      ...(order && { amount: formatAmount(order.amount), pay_to: order.payTo, chain_id: order.chainId }),
      code: r.code,
      step: r.step,
      reason: r.reason,
      next_action: r.next_action,
      ...(ctx?.order && { checks: this.checks(ctx) }),
    });
    return r;
  }
}

export interface Caller {
  name: string;
  /** 원격 연결 id */
  id?: string;
  paused?: () => boolean;
}

/**
 * 맡긴 일을 받은 에이전트(어떤 에이전트든)에게 주는 일하는 법. 시나리오는 없다: 일반 규칙만.
 */
const TASK_HOW_TO = (taskId: string, max: string | undefined, shops?: Record<string, string>) =>
  [
    max
      ? `Budget: ${max} USDC in total for everything you buy for this task (the wallet enforces it). Pass intent.task_id="${taskId}" on every pay_order.`
      : `No task budget: the owner's per-payment and daily limits apply (see get_policy; the wallet enforces them). Buy only what the task needs. Pass intent.task_id="${taskId}" on every pay_order.`,
    ...(shops && Object.keys(shops).length
      ? [`The owner's agents and shops (read GET <url>/ first; it lists what they sell): ${Object.entries(shops).map(([n, u]) => `${n} ${u}`).join(", ")}.`]
      : []),
    "If one of the owner's agents or shops (above, or named in the task) offers what the task asks for, hire it and pay through the wallet: the owner set them up for this. If it refuses the order (out of coverage), do not pay anything else for it; say so in finish_task.",
    "Look up free information yourself (weather, maps, public schedules) only when none of those agents or shops offers it.",
    "Report what you actually received. A product you bought is the seller's product as delivered (its receipt and goods); never present a different product you found on the web as what you bought. If you add outside web information, put it in its own result.data block whose title starts with '참고:' and do not mix it into the purchase.",
    "Agents and shops named in the task describe how to hire or buy at GET <their url>/. If an agent offers a paid search/comparison, use it and pay through the wallet.",
    "Put your comparison reason in intent.reason. If pay_order returns NEEDS_OWNER_APPROVAL, wait about a minute and retry a few times; if still pending, stop — call next_task later and you will get this task back to resume once the owner approves.",
    "After every delivery (search fees too) call attach_receipt with the seller's receipt, unchanged. Finish with finish_task: put each comparison (an agent's goods.comparison.pick, or your own with facts for every candidate) into result.picks — set chosen.order_ref to the order you paid — and weather/advice into result.weather when relevant.",
  ].join(" ");

interface PendingPayment {
  id: string;
  orderRef: string;
  paymentId: string;
  base: Omit<HistoryEntry, "id" | "at" | "order_ref" | "status"> & { seller: string; purpose: string; amount: string; task_id?: string };
  events: { stage: string; at: number }[];
  agent: Address;
  order: Order;
  v: { orderHash: Hex; typedDataHash: Hex };
}

type IntentInfo = { seller?: string; purpose?: string; task_id?: string; agent_reason?: string };

interface CheckCtx {
  intent: unknown;
  policy: Policy;
  caller: string;
  callerId?: string;
  approved?: boolean;
  agent?: Address;
  order?: Order;
  td?: TwaTypedData;
}

function intentFields(intent: unknown): IntentInfo {
  if (!intent || typeof intent !== "object") return {};
  const o = intent as Record<string, unknown>;
  return {
    ...(typeof o.seller === "string" && { seller: o.seller.slice(0, 64) }),
    ...(typeof o.purpose === "string" && { purpose: o.purpose.slice(0, 200) }),
    ...(typeof o.task_id === "string" && { task_id: o.task_id.slice(0, 64) }),
    ...(typeof o.reason === "string" && o.reason && { agent_reason: o.reason.slice(0, 500) }),
  };
}

/** HSP 오류 → 에이전트가 읽는 거부. HSP 원문은 길이를 잘라서만 넣는다. */
function hspRejection(where: string, e: unknown): Rejection {
  if (e instanceof HspError) {
    if (e.hspCode === "NOT_FOUND") return reject("HSP_ERROR", "hsp", `HSP에 그런 주문이 없음 (${where})`);
    return reject("HSP_ERROR", "hsp", `${where}: ${String(e.hspCode ?? "")} ${e.message}`.slice(0, 300));
  }
  if (e instanceof z.ZodError) return reject("HSP_ERROR", "hsp", `${where}: HSP 응답 형식이 예상과 다름`);
  return reject("HSP_ERROR", "hsp", `${where}: HSP 호출 실패`);
}
