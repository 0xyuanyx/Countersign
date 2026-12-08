// 사용자 API 클라이언트 (apps/owner-api/README.md). 모양은 서버 응답 그대로 둔다.

export type CheckField = "payee" | "amount" | "chain" | "token" | "expiry" | "signer";
export type CheckResult = "match" | "mismatch" | "needs_approval" | "unchecked";
export type Check = { field: string; result: CheckResult; expected?: string; actual?: string };

export type HistoryEntry = {
  id: string;
  at: number;
  order_ref: string;
  /** paid = HSP payment-finalized까지 확인, confirming = 서명·제출은 됐고 확정 전(돈이 나갔을 수 있음), failed = 돈이 나가지 않음 */
  status: "paid" | "rejected" | "pending" | "failed" | "confirming";
  seller?: string;
  purpose?: string;
  amount?: string;
  pay_to?: string;
  chain_id?: number;
  code?: string;
  step?: string;
  reason?: string;
  next_action?: string;
  payment_id?: string;
  hsp_status?: string;
  simulated?: boolean;
  /** "chain": HSP가 확정 대신 오류를 줘서 지갑이 체인 finalized 블록으로 직접 확인하고 paid로 바꿈. 없으면 HSP payment-finalized가 근거 */
  finality?: "chain" | "hsp" | string;
  /** 지갑이 체인의 USDC Transfer·finalized 블록과 직접 대조함 */
  chain_verified?: boolean;
  /** HSK 테스트넷 증거 레지스트리 기록 거래 */
  evidence_tx?: string;
  evidence_chain_id?: number;
  evidence_url?: string;
  evidence_error?: string;
  /** 진짜 HSP: 결제할 때 낸 네트워크 수수료(USDC 글자, 예 "0.000085"). 실제로 나간 돈 = amount + network_fee */
  network_fee?: string;
  tx_hash?: string;
  order_hash?: string;
  typed_data_hash?: string;
  checks?: Check[];
  agent?: string;
  task_id?: string;
  request_id?: string;
  events?: { stage: string; at: number }[];
  /** 에이전트가 쓴 고른 이유·비교 근거 (최대 500자). 에이전트 말이라 지갑은 검증하지 않는다 */
  agent_reason?: string;
  /** 출금 등 실제 체인 거래일 때만 (지갑 서버가 붙여 줌) */
  explorer_url?: string;
  /** 판매자가 준 확인서(산 것). 판매 서버 응답에서 온 값 */
  receipt?: Receipt;
  /** 사용자가 내역에서 숨김 (지우지는 않음) */
  hidden?: boolean;
  kind?: string;
  to?: string;
};

export type PolicySummary = {
  agent: string;
  account?: string;
  chains: { chain_id: number; token: string }[];
  per_tx_max: string;
  daily_max: string;
  spent_24h: string;
  remaining_24h: string;
  sellers: { name: string; address: string }[];
  paused: boolean;
  paused_reason?: string;
  approval_mode?: "unknown_seller" | "every_payment";
  /** 사용자가 이 에이전트 정책을 아직 한 번도 저장하지 않음 → 일·결제가 막혀 있다 (POLICY_NOT_CONFIRMED) */
  needs_setup?: boolean;
  /** 결제 한 번에 낼 수 있는 네트워크 수수료 최대 (USDC). 0이나 없음이면 수수료가 붙는 실제 HSP 결제는 거절 */
  max_network_fee?: string | null;
  editable_by_agent: false;
};

export type PolicyFileJson = {
  agent: string;
  accountIndex: number;
  chains: number[];
  token: string;
  perTxMax: string;
  dailyMax: string;
  sellers: Record<string, string>;
  [k: string]: unknown;
};

export type PurchaseRequest = {
  id: string;
  order_ref: string;
  status: "pending" | "approved" | "rejected";
  reason: "unknown_seller" | "every_payment";
  seller: string;
  purpose: string;
  amount: string;
  amount_raw: string;
  pay_to: string;
  chain_id: number;
  token: string;
  order_expires_at: number;
  task_id?: string;
  agent?: string;
  created_at: number;
  decided_at?: number;
  remember?: boolean;
  agent_reason?: string;
};

export type Receipt = { title: string; kind?: string; lines?: { label: string; value: string }[]; confirmation?: string; url?: string };

export type PickOption = { name: string; detail?: string; price?: string; facts?: { label: string; value: string }[]; order_ref?: string; history_id?: string };
/** 에이전트가 일을 끝내며 남긴 정리 (에이전트 말이라 지갑이 검증하지 않음) */
export type TaskResult = {
  summary?: string;
  weather?: {
    place: string;
    days: { date: string; sky?: "sun" | "cloud" | "rain" | "snow"; high?: number; low?: number; rain_pct?: number }[];
    advice?: { clothing?: string; umbrella?: boolean; note?: string };
  };
  picks?: { kind?: string; label: string; total?: number; criteria?: string[]; chosen: PickOption; others?: (PickOption & { reason?: string })[] }[];
  /** 산 데이터(시세표·보고서): 표 제목과 줄들. 결제 내역과 이어지면 history_id */
  data?: { title: string; rows: { name: string; value: string; note?: string }[]; source?: string; order_ref?: string; history_id?: string }[];
};

export type Task = {
  id: string;
  text: string;
  /** 일 예산 (선택). 없으면 정책의 건당·하루 한도만 */
  max_amount?: string;
  max_amount_raw?: string;
  status: "open" | "working" | "paused" | "paid" | "done" | "failed" | "cancelled";
  agent?: string;
  order_refs: string[];
  note?: string;
  result?: TaskResult;
  /** 사용자가 끝난 일 카드를 확인한 때. 없으면 홈에 카드가 남는다 */
  acknowledged_at?: number;
  created_at: number;
  updated_at: number;
};

export type Agent = {
  id: string;
  name: string;
  created_at: number;
  disconnected_at?: number;
  connected: boolean;
  last_activity_at?: number;
  /** 이 에이전트만 멈춤 (지갑 서버가 지원할 때만 옴) */
  paused?: boolean;
  /** 사용자가 아직 기본 규칙을 저장하지 않음 (서버가 줄 때만) */
  needs_setup?: boolean;
  /** 에이전트마다 따로 가진 결제 계정 (니모닉 번호, 첫 에이전트 = 1번) */
  account_index?: number;
  address?: string;
  chain_id?: number;
  /** 서버가 주는 "끊기지 않음". 앱은 connected를 이 뜻으로 맞춰 둔다 (agents() 참고) */
  active?: boolean;
  /** 그 토큰으로 MCP에 처음 붙은 시각 / 마지막으로 본 시각 */
  attached_at?: number;
  last_seen_at?: number;
  /** 목록에서 숨김 (연결 끊고 잔액 0일 때만). 결제 기록은 서버에 남는다 */
  hidden?: boolean;
};
export type CatalogChip = {
  id: string;
  label: string;
  task_text: string;
  price?: string;
  seller?: string;
  scenario: "normal" | "new_seller" | "over_limit" | "payee_swap" | "amount_swap" | "chain_swap" | "injection" | string;
  scenario_label?: string;
  /** 칩에 보일 짧은 이름 (예: "도쿄 출장 항공권·숙소 예약"). 없으면 앱이 task_text에서 줄인다 */
  short_label?: string;
  exceeds_per_tx?: boolean;
  /** compare 칩: 정답 sku (비교 과제 채점용, 앱은 보여 주지 않음) */
  expected?: string;
  /** 이 일 전체에 맞는 예산 (맡기기 최대 금액 기본값) */
  suggested_max_amount?: string;
};
export type Deposit = { address: string; chain_id: number; token: string; token_symbol?: string; explorer_url?: string };
export type AgentDetail = { agent: Agent; policy?: PolicySummary; balance?: Balance; deposit?: Deposit };
/** status: done = 체인에서 확인됨, pending = 보냈지만 영수증 전 (같은 request_id로 다시 보내면 확인만 이어서 함) */
export type Withdrawal = { tx_hash?: string; explorer_url?: string; amount: string; from: string; to: string; status?: "done" | "pending"; request_id?: string };
/** POST /api/agents 응답. token·url은 이때 한 번만 온다 (비밀번호와 같다) */
export type NewAgent = {
  id: string;
  name: string;
  token: string;
  connect: { url: string; claude_connector: string; claude_code: string; codex: string; cursor: string };
  account_index?: number;
  address?: string;
  deposit?: Deposit;
};
export type Balance = {
  account?: string;
  balances: { chain_id: number; balance?: string; error?: string }[];
  /** 가스용 ETH (에이전트별 잔액에만 옴) */
  native?: string;
  explorer_url?: string;
};
/** GET /api/agents/:id/balance 원래 모양 */
type AgentBalanceRaw = { chain_id?: number; token?: string; usdc?: string; native?: string; explorer_url?: string; address?: string; error?: string };
export type PauseState = { paused: boolean; at: number; reason?: string };
export type PaymentMode = "hsp" | "mock";
/** offline: 지갑 서버에 닿지 않음 (HSP 문제가 아님). unsupported: 결제 상태를 모르는 예전 지갑 서버 */
export type PaymentStatus = { state: "ready" | "mock" | "ip_blocked" | "unavailable" | "unsupported" | "offline"; chainId?: number };
/** legacy: 결제 상태 확인이 없는 예전 지갑 서버. 결제 모드·접수 번호 없이 보내고, 예산이 필수였던 서버면 fallbackMax로 한 번 다시 */
export type TaskSubmission = { agentId?: string; paymentMode?: PaymentMode; requestId: string; legacy?: { fallbackMax?: string } };

export interface OwnerApi {
  readonly mock: boolean;
  /** 지금 보고 있는 에이전트. 정해 두면 정책·잔액·내역·요청·일이 그 에이전트 것만 온다 */
  agentId?: string;
  /** 매칭 확인: 주소에 닿는지 + 토큰이 맞는지 */
  verify(): Promise<void>;
  policy(): Promise<PolicySummary>;
  policyFile(): Promise<PolicyFileJson>;
  patchPolicy(body: Partial<Pick<PolicyFileJson, "perTxMax" | "dailyMax" | "sellers" | "chains">> & { approvalMode?: string; maxNetworkFee?: string | null }): Promise<PolicySummary>;
  history(limit?: number): Promise<HistoryEntry[]>;
  balance(): Promise<Balance>;
  paymentStatus(): Promise<PaymentStatus>;
  pause(reason?: string): Promise<PauseState>;
  resume(): Promise<PauseState>;
  requests(status?: "pending" | "approved" | "rejected"): Promise<PurchaseRequest[]>;
  approve(id: string, remember?: boolean): Promise<PurchaseRequest>;
  reject(id: string): Promise<PurchaseRequest>;
  tasks(): Promise<Task[]>;
  createTask(text: string, submission: TaskSubmission): Promise<Task>;
  cancelTask(id: string): Promise<Task>;
  /** 이 일만 멈추기·다시 시작 (지갑 서버에 없으면 UNSUPPORTED) */
  pauseTask(id: string, paused: boolean): Promise<Task>;
  /** 끝난 일 카드 확인 (지갑 서버에 없으면 UNSUPPORTED → 앱이 이 폰에만 기억) */
  ackTask(id: string): Promise<Task>;
  agents(): Promise<Agent[]>;
  createAgent(name: string): Promise<NewAgent>;
  disconnectAgent(id: string): Promise<Agent>;
  /** 아래 둘은 지갑 서버에 아직 없을 수 있다 → 404 "없는 경로"면 UNSUPPORTED */
  renameAgent(id: string, name: string): Promise<Agent>;
  pauseAgent(id: string, paused: boolean): Promise<Agent>;
  agentDetail(id: string): Promise<AgentDetail>;
  /** 에이전트 계정의 USDC를 사용자 계정(0번)으로. amount가 없으면 전액. 실제 체인 거래 */
  /** requestId: 출금 버튼을 누를 때 한 번 만든 값. 다시 시도해도 같은 값을 보내면 출금은 한 번만 된다 */
  withdraw(id: string, amount: string, requestId: string): Promise<Withdrawal>;
  /** 목록에서 숨기기. 서버가 숨김을 저장하면 true, 못 하면 false (앱이 이 폰에만 저장) */
  hideAgent(id: string): Promise<boolean>;
  /** 판매 서버 상품으로 만든 추천 칩 (GET /api/catalog) */
  catalog(): Promise<CatalogChip[]>;
}

export const NO_SERVER_URL = "연결 코드에 지갑 서버 주소가 없어요. 맥에서 QR을 다시 띄워 주세요";
export const UNSUPPORTED = "지갑 서버가 아직 이 기능을 지원하지 않아요";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** 서버가 준 이유 코드 (WITHDRAW_PENDING, POLICY_NOT_CONFIRMED 등) */
    readonly code?: string,
  ) {
    super(message);
  }
}

export class HttpOwnerApi implements OwnerApi {
  readonly mock = false;
  /**
   * base = 사용자 API 주소 (매칭 QR의 api=, 예: 맥 터널 https://wallet.example.com).
   * 빈 문자열이면 앱과 같은 주소의 /api (로컬 Vite 개발 서버가 사용자 API로 넘겨 줌). Vercel에 올린 앱은 항상 base가 있어야 한다.
   */
  constructor(
    private readonly base: string,
    private readonly token: string,
  ) {}

  // 토큰은 모든 요청에 붙인다: 터널로 연 사용자 API(공개 모드)는 읽기·긴급 정지에도 토큰을 요구한다
  private async call<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          ...(body !== undefined && { "Content-Type": "application/json" }),
          Authorization: `Bearer ${this.token}`,
          // ngrok 무료 주소는 브라우저 요청에 경고 페이지(HTML, CORS 헤더 없음)를 끼워 넣는다. 이 헤더가 있으면 건너뛴다
          ...(this.base && { "ngrok-skip-browser-warning": "1" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        cache: "no-store",
        ...(timeoutMs && { signal: AbortSignal.timeout(timeoutMs) }),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") throw new ApiError(0, "지갑 서버가 응답하지 않아요");
      throw new ApiError(0, "지갑 서버에 닿지 않아요");
    }
    // 앱과 같은 주소에 /api가 없으면(Vercel 등) JSON이 아닌 페이지가 온다 → 매칭 링크에 사용자 API 주소(api=)가 빠진 것
    if (!this.base && !(res.headers.get("content-type") ?? "").includes("json")) throw new ApiError(0, NO_SERVER_URL);
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; code?: string };
    // 앱 서버(Vite 프록시·터널)는 살아 있는데 사용자 API가 꺼져 있으면 502~504가 온다
    // 지갑 서버가 직접 돌려준 출금·HSP 상태 오류는 메시지와 코드를 그대로 보존한다.
    if (res.status >= 502 && res.status <= 504 && !(data.ok === false && data.error)) throw new ApiError(0, "지갑 서버에 닿지 않아요");
    if (res.status === 404 && data.error === "없는 경로") throw new ApiError(404, UNSUPPORTED);
    if (!res.ok) throw new ApiError(res.status, data.error || (data.code && CODE_TEXT[data.code]?.title) || `오류 ${res.status}`, data.code);
    return data as T;
  }

  async verify(): Promise<void> {
    try {
      await this.call("GET", "/api/policy");
    } catch (e) {
      // 공개 모드 사용자 API는 읽기부터 토큰을 본다
      if (e instanceof ApiError && e.status === 401) throw new ApiError(401, "연결 코드가 맞지 않아요");
      throw e;
    }
    // 로컬 사용자 API는 읽기에 토큰이 필요 없어서, 토큰이 맞는지는 없는 요청을 거절해 보는 걸로 확인한다 (401 = 토큰 틀림, 404 = 토큰 맞음)
    try {
      await this.call("POST", "/api/requests/pairing_check/reject", {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return;
      if (e instanceof ApiError && e.status === 401) throw new ApiError(401, "연결 코드가 맞지 않아요");
      throw e;
    }
  }
  agentId?: string;
  /** 지갑 서버가 /api/agents/:id/… 를 아직 모르면 전역 경로로 (첫 에이전트 기준) */
  private perAgent = true;
  private get aPath(): string | undefined {
    return this.agentId && this.perAgent ? `/api/agents/${encodeURIComponent(this.agentId)}` : undefined;
  }
  private get aQuery(): string {
    return this.agentId ? `agentId=${encodeURIComponent(this.agentId)}` : "";
  }
  private async scoped<T>(method: string, sub: string, global: string, body?: unknown): Promise<T> {
    const base = this.aPath;
    if (!base) return this.call<T>(method, global, body);
    try {
      return await this.call<T>(method, `${base}${sub}`, body);
    } catch (e) {
      if (e instanceof ApiError && e.message === UNSUPPORTED) {
        // 에이전트별 API가 아예 없는 옛 서버일 때만(정책·내역도 없음) 전부 옛 주소로. 기능 하나만 없으면 이번 요청만 옛 주소로
        if (sub === "/policy" || sub.startsWith("/history")) this.perAgent = false;
        return this.call<T>(method, global, body);
      }
      throw e;
    }
  }
  policy = () => this.scoped<PolicySummary>("GET", "/policy", "/api/policy");
  policyFile = () => this.scoped<PolicyFileJson>("GET", "/policy/file", "/api/policy/file");
  patchPolicy = (body: object) => this.scoped<PolicySummary>("PATCH", "/policy", "/api/policy", body);
  history = async (limit = 50) => (await this.scoped<{ entries: HistoryEntry[] }>("GET", `/history?limit=${limit}`, `/api/history?limit=${limit}`)).entries;
  balance = async (): Promise<Balance> => {
    const raw = await this.scoped<Balance | AgentBalanceRaw>("GET", "/balance", "/api/balance");
    return normBalance(raw);
  };
  // 서버는 HSP 확인을 5초에 끊는다. 터널까지 더해 8초 넘게 답이 없으면 지갑 서버 쪽 문제로 본다
  paymentStatus = () => this.call<PaymentStatus>("GET", "/api/payment-status", undefined, 8_000);
  pause = (reason?: string) => this.call<PauseState>("POST", "/api/pause", reason ? { reason } : {});
  resume = () => this.call<PauseState>("POST", "/api/resume", {});
  requests = async (status?: string) => {
    const q = [status && `status=${status}`, this.aQuery].filter(Boolean).join("&");
    return (await this.call<{ requests: PurchaseRequest[] }>("GET", `/api/requests${q ? `?${q}` : ""}`)).requests;
  };
  approve = (id: string, remember?: boolean) =>
    this.call<PurchaseRequest>("POST", `/api/requests/${encodeURIComponent(id)}/approve`, remember ? { remember: true } : {});
  reject = (id: string) => this.call<PurchaseRequest>("POST", `/api/requests/${encodeURIComponent(id)}/reject`, {});
  tasks = async () => (await this.call<{ tasks: Task[] }>("GET", `/api/tasks${this.aQuery ? `?${this.aQuery}` : ""}`)).tasks;
  createTask = async (text: string, { legacy, ...submission }: TaskSubmission): Promise<Task> => {
    const post = (body: object) => this.call<Task>("POST", "/api/tasks", body, 20_000);
    if (!legacy) return post({ text, ...submission });
    // 예전 지갑 서버는 모르는 칸이 있으면 거절한다 → 글과 에이전트만
    const body = { text, ...(submission.agentId && { agentId: submission.agentId }) };
    try {
      return await post(body);
    } catch (e) {
      // 일 예산이 필수였던 더 예전 서버: 코드 없는 400이면 하루 최대를 넣어 한 번만 다시
      if (legacy.fallbackMax && e instanceof ApiError && e.status === 400 && !e.code) return post({ ...body, maxAmount: legacy.fallbackMax });
      throw e;
    }
  };
  cancelTask = (id: string) => this.call<Task>("POST", `/api/tasks/${encodeURIComponent(id)}/cancel`, {});
  // 지갑 서버(b1414df~)의 connected는 "실제로 붙은 적 있음"이고 active가 "끊기지 않음"이다.
  // 앱은 connected = 끊기지 않음, 붙었는지는 attached()로 따로 본다
  pauseTask = (id: string, paused: boolean) => this.call<Task>("POST", `/api/tasks/${encodeURIComponent(id)}/${paused ? "pause" : "resume"}`, {});
  ackTask = (id: string) => this.call<Task>("POST", `/api/tasks/${encodeURIComponent(id)}/ack`, {});
  agents = async () =>
    (await this.call<{ agents: Agent[] }>("GET", "/api/agents")).agents.map((a) => (a.active === undefined ? a : { ...a, connected: a.active }));
  createAgent = (name: string) => this.call<NewAgent>("POST", "/api/agents", { name });
  disconnectAgent = (id: string) => this.call<Agent>("POST", `/api/agents/${encodeURIComponent(id)}/disconnect`, {});
  renameAgent = (id: string, name: string) => this.call<Agent>("PATCH", `/api/agents/${encodeURIComponent(id)}`, { name });
  pauseAgent = (id: string, paused: boolean) => this.call<Agent>("POST", `/api/agents/${encodeURIComponent(id)}/${paused ? "pause" : "resume"}`, {});
  agentDetail = async (id: string) => {
    const d = await this.call<AgentDetail & { balance?: AgentBalanceRaw }>("GET", `/api/agents/${encodeURIComponent(id)}`);
    return { ...d, balance: d.balance ? normBalance(d.balance) : undefined };
  };
  catalog = async () =>
    (await this.call<{ chips?: CatalogChip[] }>("GET", `/api/catalog${this.agentId ? `?agent=${encodeURIComponent(this.agentId)}` : ""}`)).chips ?? [];
  hideAgent = async (id: string) => {
    try {
      const a = await this.call<Agent & { agent?: Agent }>("PATCH", `/api/agents/${encodeURIComponent(id)}`, { hidden: true });
      return (a.agent ?? a).hidden === true;
    } catch (e) {
      if (e instanceof ApiError && (e.message === UNSUPPORTED || e.status === 400)) return false;
      throw e;
    }
  };
  withdraw = (id: string, amount: string, requestId: string) =>
    this.call<Withdrawal>("POST", `/api/agents/${encodeURIComponent(id)}/withdraw`, { amount, request_id: requestId });
}

/** 전역 /api/balance 모양과 에이전트별 모양({usdc, native})을 하나로 */
function normBalance(raw: Balance | AgentBalanceRaw): Balance {
  if ("balances" in raw && Array.isArray(raw.balances)) return raw as Balance;
  const r = raw as AgentBalanceRaw;
  return {
    account: r.address,
    balances: [{ chain_id: r.chain_id ?? 11155111, ...(r.usdc !== undefined ? { balance: r.usdc } : { error: r.error ?? "잔액을 못 읽었어요" }) }],
    native: r.native,
    explorer_url: r.explorer_url,
  };
}

/** 정책 요약의 체인 번호들 */
export function chainIds(p: PolicySummary | undefined): number[] {
  return (p?.chains ?? []).map((c) => (typeof c === "number" ? c : c.chain_id));
}

// 해커톤 테스트는 Ethereum Sepolia의 Circle USDC (운영진 안내, 11/26). HSK 메인넷은 다음 단계
export const CHAIN_NAME: Record<number, string> = { 11155111: "Ethereum Sepolia", 84532: "Base Sepolia", 1: "Ethereum", 8453: "Base", 133: "HSK 테스트넷", 177: "HSK 메인넷" };

/** 블록 탐색기 (서버가 explorer_url을 주면 그걸 먼저 쓴다) */
export const EXPLORER: Record<number, string> = { 11155111: "https://eth-sepolia.blockscout.com", 133: "https://testnet-explorer.hskchain.net", 177: "https://hsk.blockscout.com" };
export function txUrl(e: { tx_hash?: string; chain_id?: number; explorer_url?: string }): string | undefined {
  if (e.explorer_url) return e.explorer_url;
  const base = e.chain_id !== undefined ? EXPLORER[e.chain_id] : undefined;
  return e.tx_hash && base ? `${base}/tx/${e.tx_hash}` : undefined;
}
export function addressUrl(addr: string, chainId = 11155111): string | undefined {
  const base = EXPLORER[chainId];
  return base ? `${base}/address/${addr}` : undefined;
}

/** 거부 코드 → 사람 말 (PROJECT.md §5.4) */
export const CODE_TEXT: Record<string, { title: string; short: string }> = {
  PAYEE_MISMATCH: { title: "받는 주소가 바뀐 청구서예요", short: "받는 주소가 달라요" },
  AMOUNT_OVER_INTENT: { title: "맡긴 금액보다 비싼 청구서예요", short: "맡긴 금액을 넘었어요" },
  OVER_LIMIT: { title: "한도를 넘는 결제예요", short: "한도를 넘었어요" },
  TYPED_DATA_MISMATCH: { title: "서명할 내용이 주문과 달라요", short: "서명 내용이 달라요" },
  CHAIN_OR_TOKEN_NOT_ALLOWED: { title: "허용하지 않은 체인이나 토큰이에요", short: "허용 안 된 체인·토큰" },
  EXPIRED: { title: "만료된 주문이에요", short: "주문이 만료됐어요" },
  DUPLICATE: { title: "이미 결제한 주문이에요", short: "이미 결제한 주문" },
  SIGNATURE_INVALID: { title: "서명자가 이 지갑이 아니에요", short: "서명자가 달라요" },
  TICKET_INVALID: { title: "검증을 거치지 않은 서명 요청이에요", short: "검증 없이 서명 요청" },
  INVALID_INPUT: { title: "에이전트가 보낸 형식이 잘못됐어요", short: "형식 오류" },
  WALLET_PAUSED: { title: "긴급 정지 중이라 막았어요", short: "긴급 정지 중" },
  HSP_ERROR: { title: "HSP에서 주문을 확인하지 못했어요", short: "HSP 확인 실패" },
  SIGNER_UNAVAILABLE: { title: "서명기가 꺼져 있어요", short: "서명기 꺼짐" },
  POLICY_INVALID: { title: "정책 파일에 문제가 있어요", short: "정책 오류" },
  PAYMENT_UNCONFIRMED: { title: "결제를 확인하는 중에 연결이 끊겼어요", short: "확인이 끊김" },
  TASK_PAUSED: { title: "멈춘 일이라 결제하지 않았어요", short: "멈춘 일" },
  INSUFFICIENT_FUNDS: { title: "잔액이 모자라서 결제하지 않았어요", short: "잔액 부족 · 입금이 필요해요" },
  BALANCE_UNAVAILABLE: { title: "잔액을 읽지 못해서 결제하지 않았어요", short: "잔액을 못 읽음" },
  POLICY_NOT_CONFIRMED: { title: "기본 규칙을 정하기 전이라 막았어요", short: "규칙 확인 필요" },
  WITHDRAW_PENDING: { title: "출금을 처리하는 중이에요", short: "출금 처리 중" },
  TASK_OVER_DAILY: { title: "일 예산이 하루 최대보다 커요", short: "하루 최대 초과" },
  NEEDS_OWNER_APPROVAL: { title: "처음 보는 판매자예요", short: "승인 대기" },
  OWNER_REJECTED: { title: "내가 거절한 구매예요", short: "내가 거절함" },
};
