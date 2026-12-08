import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { parseAmount as parseAmountText, parseUint, uintToString } from "./amount.js";
import type { SpendLedger } from "./policy.js";

/**
 * 로컬 상태 파일 (~/.countersign, COUNTERSIGN_HOME으로 바꿀 수 있음).
 * 지갑 MCP·signer·사용자 API가 같은 폴더를 본다. 폴더는 0700, 파일은 0600.
 * 키·서명 원문은 여기에 쓰지 않는다 (AGENTS.md 규칙 2).
 */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.COUNTERSIGN_HOME || join(homedir(), ".countersign");
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writePrivate(path: string, text: string): void {
  ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
  chmodSync(path, 0o600);
}

function appendPrivate(path: string, line: string): void {
  ensureDir(dirname(path));
  appendFileSync(path, `${line}\n`, { mode: 0o600 });
}

function readJsonLines(path: string): unknown[] {
  if (!existsSync(path)) return [];
  const out: unknown[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // 깨진 줄(쓰다가 끊긴 마지막 줄 등)은 건너뛴다
    }
  }
  return out;
}

// ─── 지출 기록 (일일 한도·중복 결제) ──────────────────────────────────────────

const LedgerLineSchema = z.object({ orderRef: z.string(), amount: z.string(), at: z.number().int() });

/**
 * 파일에 남는 지출 기록. 프로세스를 다시 켜도 일일 한도와 중복 결제 검사가 이어진다.
 * 한 프로세스가 한 파일을 쓴다 (signer는 signer-ledger.jsonl, 지갑 MCP는 wallet-ledger.jsonl).
 */
export class FileSpendLedger implements SpendLedger {
  private entries: { orderRef: string; amount: bigint; at: number }[] = [];
  private paid = new Set<string>();
  /** 마지막으로 읽은 파일 크기. 다른 객체·프로세스(같은 계정을 쓰는 stdio 지갑, 원격 지갑)가 덧붙이면 다시 읽는다 */
  private size = -1;

  constructor(private readonly path: string) {
    this.sync();
  }
  private sync(): void {
    const size = existsSync(this.path) ? statSync(this.path).size : 0;
    if (size === this.size) return;
    const entries: typeof this.entries = [];
    const paid = new Set<string>();
    for (const raw of readJsonLines(this.path)) {
      const p = LedgerLineSchema.safeParse(raw);
      if (!p.success) continue;
      entries.push({ orderRef: p.data.orderRef, amount: parseUint(p.data.amount), at: p.data.at });
      paid.add(p.data.orderRef);
    }
    this.entries = entries;
    this.paid = paid;
    this.size = size;
  }
  spentSince(since: number): bigint {
    this.sync();
    return this.entries.filter((e) => e.at > since).reduce((s, e) => s + e.amount, 0n);
  }
  isPaid(orderRef: string): boolean {
    this.sync();
    return this.paid.has(orderRef);
  }
  record(orderRef: string, amount: bigint, at: number): void {
    this.sync();
    if (this.paid.has(orderRef)) throw new Error("이미 기록된 주문");
    appendPrivate(this.path, JSON.stringify({ orderRef, amount: uintToString(amount), at }));
    this.sync();
  }
}

// ─── 결제 정지 스위치 ─────────────────────────────────────────────────────────

const PauseSchema = z.object({ paused: z.boolean(), at: z.number().int(), reason: z.string().max(200).optional() });
export type PauseState = z.infer<typeof PauseSchema>;

/**
 * 사용자의 정지 스위치. 사용자 API(앱)만 쓴다. MCP 도구로는 열지 않는다 (AGENTS.md 규칙 4).
 * 지갑 MCP와 signer가 결제·서명할 때마다 다시 읽는다. 파일이 깨져 있으면 "정지"로 본다 (fail-closed).
 */
export function readPause(path: string): PauseState {
  if (!existsSync(path)) return { paused: false, at: 0 };
  try {
    const p = PauseSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return p.success ? p.data : { paused: true, at: 0, reason: "정지 파일을 읽을 수 없음" };
  } catch {
    return { paused: true, at: 0, reason: "정지 파일을 읽을 수 없음" };
  }
}

export function writePause(path: string, state: PauseState): void {
  writePrivate(path, JSON.stringify(PauseSchema.parse(state)));
}

// ─── 결제 내역 (승인·거부) ────────────────────────────────────────────────────

export const HistoryEntrySchema = z.object({
  id: z.string(),
  at: z.number().int(),
  order_ref: z.string(),
  /**
   * paid: HSP payment-finalized까지 확인 / confirming: 서명·제출은 됐는데 아직 확정 전이거나 확인이 끊김 (돈이 나갔을 수 있음)
   * rejected: 서명 안 함 / pending: 사용자 승인 대기 (서명 안 함) / failed: 돈이 나가지 않음 (HSP가 서명을 안 받음, 또는 실패 통보)
   * 같은 id가 여러 번 쌓이면 마지막 것이 그 결제의 현재 상태다 (list가 합쳐 준다)
   */
  status: z.enum(["paid", "rejected", "pending", "confirming", "failed"]),
  seller: z.string().optional(),
  purpose: z.string().optional(),
  /** 사람이 읽는 USDC 금액 ("0.1"). 주문을 못 읽은 거부에는 없다 */
  amount: z.string().optional(),
  /** 상품 가격 위로 붙은 네트워크 수수료 (HSP가 가스를 구매자에게 물리는 체인). 실제로 나간 금액 = amount + network_fee */
  network_fee: z.string().optional(),
  pay_to: z.string().optional(),
  chain_id: z.number().int().optional(),
  code: z.string().optional(),
  step: z.string().optional(),
  reason: z.string().optional(),
  next_action: z.string().optional(),
  payment_id: z.string().optional(),
  hsp_status: z.string().optional(),
  /** paid의 근거. 없으면 HSP payment-finalized, "chain"이면 HSP 확정 응답 없이 체인 finalized 블록에서 거래·수취인·금액을 직접 확인함 */
  finality: z.enum(["hsp", "chain"]).optional(),
  /** true면 지갑이 체인의 USDC Transfer(보낸 계정·수취인·토큰·서명 금액)와 finalized 블록을 직접 대조함 (HSP 응답만 믿지 않음) */
  chain_verified: z.boolean().optional(),
  /** 증거 레지스트리(EvidenceRegistry) 기록 거래·체인·탐색기 링크. 기록 실패 이유는 evidence_error */
  evidence_tx: z.string().optional(),
  evidence_chain_id: z.number().int().optional(),
  evidence_url: z.string().optional(),
  evidence_error: z.string().max(300).optional(),
  tx_hash: z.string().optional(),
  order_hash: z.string().optional(),
  typed_data_hash: z.string().optional(),
  /** 필드 6개(payee·amount·chain·token·expiry·signer) 대조표 (checks.ts) */
  checks: z
    .array(
      z.object({
        field: z.string(),
        result: z.enum(["match", "mismatch", "needs_approval", "unchecked"]),
        expected: z.string().optional(),
        actual: z.string().optional(),
      }),
    )
    .optional(),
  /** 판매자 확인서 (사용자 앱 상세 보기). 에이전트가 판매자 /deliver 응답을 그대로 옮긴다 */
  receipt: z
    .object({
      title: z.string().max(200),
      kind: z.string().max(20),
      lines: z.array(z.object({ label: z.string().max(40), value: z.string().max(200) })).max(20),
      confirmation: z.string().max(100),
      url: z.string().max(300).optional(),
    })
    .optional(),
  /** 에이전트가 적은 고른 이유 (intent.reason, 표시용) */
  agent_reason: z.string().max(500).optional(),
  /** 결제를 요청한 에이전트 연결 이름 (stdio면 "local") */
  agent: z.string().optional(),
  /** 원격 연결 id (이름을 바꿔도 이어지게). stdio 로컬 에이전트는 "local" */
  agent_id: z.string().optional(),
  /** payment(기본): 판매자 결제 / withdraw: 사용자 0번 계정으로 출금 */
  kind: z.enum(["payment", "withdraw"]).optional(),
  /** true면 HSP mock 결제라 tx_hash가 가짜다 (체인에 없음) */
  simulated: z.boolean().optional(),
  /** 실제 체인 tx면 블록 탐색기 링크 */
  explorer_url: z.string().optional(),
  /** 결제한 에이전트 계정 주소 */
  from: z.string().optional(),
  task_id: z.string().optional(),
  /** NEEDS_OWNER_APPROVAL일 때 사용자 앱의 요청 id */
  request_id: z.string().optional(),
  /** HSP 단계별 시각 (unix초): signed, finalized(payment_id 받음), submitted, 그리고 query_payment 상태가 처음 보인 시각 */
  events: z.array(z.object({ stage: z.string(), at: z.number().int() })).optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export class HistoryStore {
  constructor(private readonly path: string) {}

  append(entry: HistoryEntry): void {
    appendPrivate(this.path, JSON.stringify(HistoryEntrySchema.parse(entry)));
  }

  /** 최신순. 같은 id는 마지막 기록 하나로 합친다 (확인 중 → 확정 같은 상태 갱신) */
  list(limit = 20): HistoryEntry[] {
    const byId = new Map<string, HistoryEntry>();
    for (const raw of readJsonLines(this.path)) {
      const p = HistoryEntrySchema.safeParse(raw);
      if (!p.success) continue;
      byId.delete(p.data.id); // 다시 넣어 최신 위치로
      byId.set(p.data.id, p.data);
    }
    return [...byId.values()].reverse().slice(0, Math.max(0, limit));
  }
}

export interface StatePaths {
  dir: string;
  pause: string;
  history: string;
  walletLedger: string;
  signerLedger: string;
  ticketSecret: string;
  ownerToken: string;
  /** 실행기 전용 토큰: 에이전트 목록·일 목록 읽기와 실행기 주소 발급만 된다 (승인·출금·정책 변경은 안 됨) */
  runnerToken: string;
  signerSocket: string;
  approvals: string;
  tasks: string;
  connections: string;
  seen: string;
  historyHidden: string;
}

export function statePaths(env: NodeJS.ProcessEnv = process.env): StatePaths {
  const dir = stateDir(env);
  return {
    dir,
    pause: join(dir, "pause.json"),
    history: join(dir, "history.jsonl"),
    walletLedger: join(dir, "wallet-ledger.jsonl"),
    signerLedger: join(dir, "signer-ledger.jsonl"),
    ticketSecret: join(dir, "ticket.secret"),
    ownerToken: join(dir, "owner.token"),
    runnerToken: join(dir, "runner.token"),
    signerSocket: env.COUNTERSIGN_SIGNER_SOCKET || join(dir, "signer.sock"),
    approvals: join(dir, "approvals"),
    tasks: join(dir, "tasks"),
    connections: join(dir, "connections"),
    seen: join(dir, "connections-seen"),
    historyHidden: join(dir, "history-hidden.json"),
  };
}

/**
 * 비밀이 아닌 "프로세스 사이 공유값"(검증 티켓 HMAC 키, 사용자 API 토큰)을 0600 파일로 둔다.
 * 서명 키가 아니다. 없으면 만들고, 있으면 읽는다. 값은 출력하지 않는다.
 */
export function readOrCreateSharedSecret(path: string, create: boolean): string | undefined {
  if (existsSync(path)) {
    const v = readFileSync(path, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(v)) return v;
    if (!create) return undefined;
  }
  if (!create) return undefined;
  const v = randomBytes(32).toString("hex");
  writePrivate(path, v);
  return v;
}

/** 공유값을 새로 만든다 (사용자 토큰 바꾸기). 이전 값은 바로 무효. 새 값은 출력하지 않는다 */
export function rotateSharedSecret(path: string): void {
  writePrivate(path, randomBytes(32).toString("hex"));
}

/**
 * 내역 숨기기 (11/27 태민: 내역은 지우지 않고 숨기기만). 내역 파일은 그대로 두고, 숨긴 id 목록만 따로 둔다.
 * 숨겨도 정책 한도 계산·증거·에이전트 조회는 그대로다. 사용자 앱 목록에서만 접는다.
 */
export class HiddenSet {
  constructor(private readonly path: string) {}
  ids(): Set<string> {
    if (!existsSync(this.path)) return new Set();
    try {
      const v = JSON.parse(readFileSync(this.path, "utf8"));
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  }
  set(id: string, hidden: boolean): void {
    const s = this.ids();
    if (hidden) s.add(id);
    else s.delete(id);
    writePrivate(this.path, JSON.stringify([...s]));
  }
}

/** 맡긴 일 하나로 이미 쓴 금액 (최소 단위). 결제 완료(paid)와 확인 중(confirming)을 센다 */
export function taskSpent(history: HistoryStore, taskId: string): bigint {
  let sum = 0n;
  for (const e of history.list(5000)) {
    if (e.task_id !== taskId || e.kind === "withdraw" || (e.status !== "paid" && e.status !== "confirming") || !e.amount) continue;
    sum += parseAmountText(e.amount) + (e.network_fee ? parseAmountText(e.network_fee) : 0n);
  }
  return sum;
}
