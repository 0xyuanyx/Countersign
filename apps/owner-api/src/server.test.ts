import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { FileSpendLedger, HistoryStore, PolicyFile, readPause, statePaths } from "@countersign/wallet-core";
import { NOW, policyJson } from "@countersign/wallet-core/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOwnerApi, listenOwnerApi } from "./server.js";

const TOKEN = "a".repeat(64);
const paths = statePaths({ COUNTERSIGN_HOME: mkdtempSync(join(tmpdir(), "countersign-owner-")) });
const policyPath = join(paths.dir, "policy.json");
writeFileSync(policyPath, JSON.stringify(policyJson));
const policy = new PolicyFile(policyPath);
let server: Server;
let base: string;

beforeAll(async () => {
  new FileSpendLedger(paths.signerLedger).record("o1", 300_000n, NOW - 10);
  new HistoryStore(paths.history).append({ id: "1", at: NOW - 10, order_ref: "o1", status: "paid", amount: "0.3" });
  new HistoryStore(paths.history).append({ id: "2", at: NOW - 5, order_ref: "o2", status: "rejected", code: "PAYEE_MISMATCH" });
  server = createOwnerApi({
    policy,
    paths,
    ownerToken: TOKEN,
    account: async () => "0x0000000000000000000000000000000000000001",
    allowedOrigins: ["http://localhost:5173"],
    balances: async () => ({ account: "0x0000000000000000000000000000000000000001", balances: [{ chain_id: 133, balance: "1.5" }] }),
    now: () => NOW,
  });
  base = await listenOwnerApi(server, 0);
});
afterAll(() => void server.close());

const req = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, init);

describe("사용자 API", () => {
  it("정책 요약에 24시간 사용액과 남은 한도가 보인다", async () => {
    const r = await req("/api/policy");
    expect(await r.json()).toMatchObject({
      agent: "buyer-1",
      account: "0x0000000000000000000000000000000000000001",
      per_tx_max: "0.5",
      daily_max: "1",
      spent_24h: "0.3",
      remaining_24h: "0.7",
      paused: false,
    });
  });

  it("잔액", async () => {
    expect(await (await req("/api/balance")).json()).toMatchObject({ balances: [{ chain_id: 133, balance: "1.5" }] });
  });

  it("내역은 최신순", async () => {
    const r = (await (await req("/api/history?limit=10")).json()) as { entries: { id: string }[] };
    expect(r.entries.map((e) => e.id)).toEqual(["2", "1"]);
  });

  it("정지는 토큰 없이, 재개는 사용자 토큰이 있어야 한다", async () => {
    expect((await req("/api/pause", { method: "POST", body: JSON.stringify({ reason: "이상 거래" }) })).status).toBe(200);
    expect(readPause(paths.pause)).toMatchObject({ paused: true, reason: "이상 거래" });
    expect((await req("/api/resume", { method: "POST" })).status).toBe(401);
    expect((await req("/api/resume", { method: "POST", headers: { Authorization: `Bearer ${"b".repeat(64)}` } })).status).toBe(401);
    expect(readPause(paths.pause).paused).toBe(true);
    expect((await req("/api/resume", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    expect(readPause(paths.pause).paused).toBe(false);
  });

  it("CORS는 허용한 앱 주소에만 열린다", async () => {
    const ok = await req("/api/policy", { headers: { Origin: "http://localhost:5173" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const other = await req("/api/policy", { headers: { Origin: "https://evil.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("정책 변경은 사용자 토큰이 있어야 하고, 검증을 통과한 값만 파일에 쓴다", async () => {
    const auth = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
    const patch = (body: unknown, headers: Record<string, string> = auth) =>
      req("/api/policy", { method: "PATCH", headers, body: JSON.stringify(body) });

    expect((await patch({ perTxMax: "0.80" }, {})).status).toBe(401);
    const ok = await patch({ perTxMax: "0.80", sellers: { "profile-seller": policyJson.sellers["profile-seller"], "news-seller": "0x00000000000000000000000000000000000000a2" } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ per_tx_max: "0.8", sellers: [{ name: "profile-seller" }, { name: "news-seller" }] });
    expect(policy.get().perTxMax).toBe(800_000n);

    // 건당 > 하루, 서명 계정 변경, 모르는 필드, 잘못된 주소 → 400, 파일은 그대로
    for (const bad of [{ perTxMax: "2.00" }, { accountIndex: 2 }, { agent: "x" }, { admin: true }, { sellers: { s: "0x12" } }]) {
      const r = await patch(bad);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toMatch(/정책을 바꾸지 않음/);
    }
    expect(policy.json()).toMatchObject({ perTxMax: "0.80", accountIndex: 1, agent: "buyer-1" });
    expect((await (await req("/api/policy/file")).json()) as object).toMatchObject({ perTxMax: "0.80" });
  });

  it("정책 추가·삭제 같은 다른 쓰기 경로는 없다", async () => {
    for (const p of ["/api/policy", "/api/limits", "/api/sellers"]) {
      expect((await req(p, { method: "POST", body: "{}" })).status).toBe(404);
    }
  });
});

describe("사용자 API 공개 모드 (터널로 인터넷에 열 때)", () => {
  const pubPaths = statePaths({ COUNTERSIGN_HOME: mkdtempSync(join(tmpdir(), "countersign-owner-pub-")) });
  let pub: Server;
  let pubBase: string;
  const APP = "https://countersign-owner.vercel.app";
  beforeAll(async () => {
    pub = createOwnerApi({ policy, paths: pubPaths, ownerToken: TOKEN, allowedOrigins: [APP], requireTokenAll: true, now: () => NOW });
    pubBase = await listenOwnerApi(pub, 0);
  });
  afterAll(() => void pub.close());
  const call = (path: string, init: RequestInit = {}) => fetch(`${pubBase}${path}`, init);

  it("토큰 없이는 읽기도, 긴급 정지도 받지 않는다", async () => {
    for (const p of ["/api/policy", "/api/policy/file", "/api/history", "/api/requests", "/api/agents", "/api/pause"]) {
      expect((await call(p)).status).toBe(401);
    }
    expect((await call("/api/pause", { method: "POST", body: "{}" })).status).toBe(401);
    expect(readPause(pubPaths.pause).paused).toBe(false);
    expect((await call("/api/policy", { headers: { Authorization: `Bearer ${"b".repeat(64)}` } })).status).toBe(401);
  });

  it("맞는 토큰이면 읽고 정지할 수 있다", async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await call("/api/policy", { headers: auth })).status).toBe(200);
    expect((await call("/api/pause", { method: "POST", headers: auth, body: "{}" })).status).toBe(200);
    expect(readPause(pubPaths.pause).paused).toBe(true);
  });

  it("브라우저 사전 요청(OPTIONS)은 토큰 없이 답하고, CORS는 허용한 앱 주소에만 연다", async () => {
    const pre = await call("/api/policy", { method: "OPTIONS", headers: { Origin: APP, "Access-Control-Request-Headers": "authorization" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe(APP);
    expect(pre.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect(pre.headers.get("access-control-allow-headers")).toContain("ngrok-skip-browser-warning");
    const evil = await call("/api/policy", { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("작업을 접수할 때의 HSP 상태", () => {
  const taskPaths = statePaths({ COUNTERSIGN_HOME: mkdtempSync(join(tmpdir(), "countersign-owner-tasks-")) });
  let taskServer: Server;
  let taskBase: string;
  let state: "ready" | "mock" | "ip_blocked" | "unavailable";
  beforeAll(async () => {
    taskServer = createOwnerApi({ policy, paths: taskPaths, ownerToken: TOKEN, paymentStatus: async () => ({ state }) });
    taskBase = await listenOwnerApi(taskServer, 0);
  });
  afterAll(() => void taskServer.close());

  const submit = (text: string, options = {}) => fetch(`${taskBase}/api/tasks`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...options }),
  });
  const list = async () => (await (await fetch(`${taskBase}/api/tasks`)).json() as { tasks: { id: string; text: string }[] }).tasks;

  it("홈에서 확인한 후 IP가 바뀌면 작업을 대기열에 넣지 않는다", async () => {
    state = "ready";
    expect(await (await fetch(`${taskBase}/api/payment-status`)).json()).toEqual({ state: "ready" });
    state = "ip_blocked";
    const response = await submit("IP 변경 뒤 요청", { paymentMode: "hsp" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "HSP_IP_BLOCKED" });
    expect((await list()).some((t) => t.text === "IP 변경 뒤 요청")).toBe(false);
  });

  it("모의 결제에 동의해야 접수하며, 모의 동의를 실제 HSP 결제로 재사용하지 않는다", async () => {
    state = "mock";
    const unconfirmed = await submit("모의 동의 없는 요청");
    expect(unconfirmed.status).toBe(409);
    expect(await unconfirmed.json()).toMatchObject({ code: "MOCK_CONFIRMATION_REQUIRED" });
    expect((await submit("모의 동의 요청", { paymentMode: "mock" })).status).toBe(201);
    state = "ready";
    const changed = await submit("모드가 바뀐 요청", { paymentMode: "mock" });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ code: "PAYMENT_MODE_CHANGED" });
  });

  it("동일한 접수 요청이 동시에 도착해도 작업은 한 건이며 다른 입력으로 재사용할 수 없다", async () => {
    state = "ready";
    const options = { paymentMode: "hsp", requestId: "9ac5c8d68fb74f678d40f2583a5af591" };
    const responses = await Promise.all([submit("재전송된 요청", options), submit("재전송된 요청", options)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const [first, second] = await Promise.all(responses.map((r) => r.json() as Promise<{ id: string }>));
    expect(first?.id).toBe(second?.id);
    expect((await list()).filter((t) => t.text === "재전송된 요청")).toHaveLength(1);
    expect((await submit("다른 입력", options)).status).toBe(409);
  });

  it("입력창이 허용하는 2000자 한국어 본문을 한 번에 접수한다", async () => {
    state = "ready";
    const text = "일".repeat(2000);
    const response = await submit(text, { paymentMode: "hsp" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ text });
  });
});

describe("실행기 토큰 (키 격리 모드)", () => {
  const rPaths = statePaths({ COUNTERSIGN_HOME: mkdtempSync(join(tmpdir(), "countersign-owner-runner-")) });
  const RUNNER = "c".repeat(64);
  let srv: Server;
  let rBase: string;
  beforeAll(async () => {
    srv = createOwnerApi({ policy, paths: rPaths, ownerToken: TOKEN, runnerToken: RUNNER, requireTokenAll: true, now: () => NOW });
    rBase = await listenOwnerApi(srv, 0);
  });
  afterAll(() => void srv.close());
  const auth = { Authorization: `Bearer ${RUNNER}`, "Content-Type": "application/json" };
  const call = (path: string, init: RequestInit = {}) => fetch(`${rBase}${path}`, { ...init, headers: auth });

  it("목록 읽기와 실행기 주소 발급 경로만 열린다", async () => {
    expect((await call("/api/agents")).status).toBe(200);
    expect((await call("/api/tasks")).status).toBe(200);
    expect((await call("/api/requests?status=pending")).status).toBe(200);
    // 없는 연결이라 404지만 토큰은 통과 (401이 아님)
    expect((await call("/api/agents/nope/runner", { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("승인·재개·정책 변경·출금·정책 읽기는 실행기 토큰으로 안 된다", async () => {
    expect((await call("/api/requests/r1/approve", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await call("/api/resume", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await call("/api/policy", { method: "PATCH", body: JSON.stringify({ perTxMax: "999" }) })).status).toBe(401);
    expect((await call("/api/policy")).status).toBe(401);
    expect((await call("/api/agents/a1/withdraw", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await call("/api/agents/a1/disconnect", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await call("/api/tasks", { method: "POST", body: JSON.stringify({ text: "x" }) })).status).toBe(401);
  });

  it("사용자 토큰은 그대로 모든 경로에 쓸 수 있다", async () => {
    expect((await fetch(`${rBase}/api/policy`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
  });
});
