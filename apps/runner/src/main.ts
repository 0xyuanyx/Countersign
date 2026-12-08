#!/usr/bin/env -S npx tsx
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { statePaths } from "@countersign/wallet-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { codexMcpOffArgs, readCodexConfig } from "./codex.js";
import { taskPrompt } from "./prompt.js";

/**
 * 맡긴 일 실행기: 사용자가 폰에서 맡긴 일을 받아(next_task) 에이전트 CLI(Codex `codex exec` 또는 Claude Code `claude -p`)로
 * 실제로 처리하게 한다. 에이전트는 그 에이전트 연결의 지갑 MCP로만 결제한다 (키·정책은 지갑 쪽에 있다).
 *
 *   node_modules/.bin/tsx apps/runner/src/main.ts --all [--cli codex|claude]       # 연결된 에이전트 전부 (demo.sh가 켠다)
 *   node_modules/.bin/tsx apps/runner/src/main.ts <에이전트 이름 또는 id> [--cli …]  # 하나만
 *
 * - 사용자 API(COUNTERSIGN_OWNER_API, 기본 http://127.0.0.1:7420)에 사용자 토큰으로 에이전트마다 실행기 전용 주소를 받는다.
 * - 에이전트마다 10초마다 next_task를 확인한다. 새 일, 또는 사용자 승인이 나서 이어서 할 일이 있으면 CLI를 한 번 돌린다 (최대 15분).
 * - CLI가 끝났는데 일이 아직 진행 중이면: 사용자 승인 대기 중이면 그대로 둔다 (승인 나면 next_task가 다시 준다), 아니면 실패로 남긴다.
 * - 토큰·주소는 출력하지 않는다.
 */
const args = process.argv.slice(2);
const all = args.includes("--all");
const who = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--cli");
const cli = (args.includes("--cli") ? args[args.indexOf("--cli") + 1] : process.env.COUNTERSIGN_RUNNER_CLI) || "codex";
if ((!who && !all) || (cli !== "claude" && cli !== "codex")) {
  console.error("사용법: tsx apps/runner/src/main.ts (--all | <에이전트 이름 또는 id>) [--cli codex|claude]");
  process.exit(1);
}
const api = (process.env.COUNTERSIGN_OWNER_API || "http://127.0.0.1:7420").replace(/\/+$/, "");
// 상태 폴더: COUNTERSIGN_HOME → 없으면 demo.sh와 같은 저장소 .countersign → ~/.countersign
const repoHome = join(fileURLToPath(new URL("../../..", import.meta.url)), ".countersign");
const home = process.env.COUNTERSIGN_HOME || (existsSync(join(repoHome, "owner.token")) ? repoHome : undefined);
const tokenPath = statePaths(home ? { COUNTERSIGN_HOME: home } : process.env).ownerToken;
/**
 * 실행기 토큰(COUNTERSIGN_RUNNER_TOKEN, 키 격리 모드)이 있으면 그걸 쓴다: 목록 읽기와 실행기 주소 발급만 되는 좁은 토큰.
 * 없으면 예전처럼 사용자 토큰 (같은 사용자 모드). 매번 다시 읽는다 (토큰을 바꿔도 실행기를 다시 켤 필요 없게)
 */
const runnerToken = process.env.COUNTERSIGN_RUNNER_TOKEN;
const auth = () => ({
  Authorization: `Bearer ${runnerToken || process.env.COUNTERSIGN_OWNER_TOKEN || readFileSync(tokenPath, "utf8").trim()}`,
  "Content-Type": "application/json",
});
/** 에이전트 CLI에 넘기는 환경: 지갑 쪽 토큰·비밀값 이름은 모두 뺀다 (에이전트는 자기 MCP 주소만 받는다) */
function agentEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^COUNTERSIGN_|^OURYN_/.test(k)) continue;
    env[k] = v;
  }
  return env;
}
const POLL_MS = Number(process.env.COUNTERSIGN_RUNNER_POLL_MS || 10_000);
const TASK_TIMEOUT_MS = 15 * 60_000;

type AgentRow = { id: string; name: string; active: boolean };
interface Worker {
  agent: AgentRow;
  call: (name: string, a?: Record<string, unknown>) => Promise<Record<string, any>>;
  mcpConfig: string;
  url: string;
  busy: boolean;
  /** CLI 작업 폴더 (이 에이전트 것만) */
  work: string;
}
const workers = new Map<string, Worker>();
const dir = mkdtempSync(join(tmpdir(), "cs-runner-"));
const cleanup = () => rmSync(dir, { recursive: true, force: true });
process.on("SIGINT", () => (cleanup(), process.exit(0)));
process.on("SIGTERM", () => (cleanup(), process.exit(0)));

async function listAgents(): Promise<AgentRow[]> {
  const r = await fetch(`${api}/api/agents`, { headers: auth() });
  return (((await r.json()) as { agents?: AgentRow[] }).agents ?? []).filter((a) => a.active);
}

async function startWorker(agent: AgentRow): Promise<Worker | undefined> {
  const r = await fetch(`${api}/api/agents/${agent.id}/runner`, { method: "POST", headers: auth(), body: "{}" });
  if (!r.ok) return undefined;
  const { url } = (await r.json()) as { url: string };
  const client = new Client({ name: `countersign-runner-${agent.name}`, version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  const call = async (name: string, a: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: a });
    return JSON.parse((res.content as { text: string }[])[0]!.text) as Record<string, any>;
  };
  // CLI용 MCP 설정 (토큰이 든 주소라 0600 임시 폴더에 두고 끝나면 지운다)
  // 에이전트마다 따로 0700 폴더 (다른 에이전트의 실행기 주소를 읽지 못하게). 설정 파일은 CLI 작업 폴더 밖에 둔다
  const own = mkdtempSync(join(dir, `${agent.id}-`));
  const mcpConfig = join(own, "mcp.json");
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { countersign: { type: "http", url } } }), { mode: 0o600 });
  console.log(`countersign-runner: ${agent.name} 연결 (${cli})`);
  const work = join(own, "work");
  mkdirSync(work, { mode: 0o700 });
  return { agent, call, mcpConfig, url, busy: false, work };
}

function runCli(w: Worker, prompt: string): Promise<number> {
  const [cmd, cmdArgs] =
    cli === "claude"
      ? [
          "claude",
          [
            "-p",
            prompt,
            "--mcp-config",
            w.mcpConfig,
            "--strict-mcp-config",
            "--allowedTools",
            "mcp__countersign",
            "Bash(curl:*)",
            "Bash(sleep:*)",
            // 공짜 정보(날씨 등)는 에이전트가 직접 찾는다
            "WebSearch",
            "WebFetch",
          ],
        ]
      : [
          "codex",
          [
            "--search",
            "exec",
            "--skip-git-repo-check",
            "-s",
            "workspace-write",
            "-c",
            "sandbox_workspace_write.network_access=true",
            // 이 에이전트 연결로만 결제하게: 전역에 등록된 MCP 서버(다른 에이전트 지갑·결제 도구 포함)는 모두 끄고, 실행기 주소만 붙인다
            ...codexMcpOffArgs(readCodexConfig()),
            "-c",
            `mcp_servers.cs_runner.url="${w.url}"`,
            // 지갑 도구 호출 승인: 결제 판단은 지갑과 사용자(폰 승인)이 한다
            "-c",
            'mcp_servers.cs_runner.default_tools_approval_mode="approve"',
            // 실제 HSP 결제는 제출·확인에 수십 초 걸린다 (기본 60초면 끊길 수 있음)
            "-c",
            "mcp_servers.cs_runner.tool_timeout_sec=120",
            prompt,
          ],
        ];
  return new Promise((resolve) => {
    const child = spawn(cmd as string, cmdArgs as string[], {
      cwd: w.work,
      stdio: ["ignore", "inherit", "inherit"],
      // Claude Code의 MCP 도구 시간 제한 (실제 HSP 결제 대기)
      env: { ...agentEnv(), MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || "120000" },
    });
    const timer = setTimeout(() => child.kill("SIGTERM"), TASK_TIMEOUT_MS);
    child.on("exit", (code) => (clearTimeout(timer), resolve(code ?? 1)));
    child.on("error", () => (clearTimeout(timer), resolve(127)));
  });
}

async function tick(w: Worker): Promise<void> {
  if (w.busy) return;
  const next = await w.call("next_task");
  if (!next.task) return;
  w.busy = true;
  const task = next.task as { id: string; text: string; max_amount?: string };
  try {
    console.log(`\n▶ ${w.agent.name} ${next.resume ? "이어서" : "시작"} ${task.id}: ${task.text.slice(0, 80)}`);
    const code = await runCli(w, taskPrompt(task, String(next.how_to ?? ""), next.resume));
    // 에이전트가 보고 없이 끝났을 때: 사용자 승인 대기면 그대로 두고, 아니면 실패로 남긴다
    const q = (p: string) => fetch(`${api}${p}`, { headers: auth() }).then((r) => r.json() as Promise<any>);
    // 담당 에이전트가 없는 일도 있으니 전체 목록에서 찾는다
    const st = ((await q(`/api/tasks`)).tasks ?? []).find((t: { id: string }) => t.id === task.id)?.status;
    const waiting = ((await q(`/api/requests?status=pending&agentId=${w.agent.id}`)).requests ?? []).some((r: { task_id?: string }) => r.task_id === task.id);
    if ((st === "open" || st === "working") && !waiting) {
      await w.call("finish_task", { task_id: task.id, status: "failed", note: `에이전트가 보고 없이 끝남 (종료 코드 ${code})` });
    }
    console.log(`■ ${w.agent.name} ${task.id}: ${waiting ? "사용자 승인 대기 (승인되면 이어서)" : (st ?? "?")}`);
  } finally {
    w.busy = false;
  }
}

console.log(`countersign-runner: ${all ? "연결된 에이전트 전부" : who}의 맡긴 일을 기다리는 중 (${cli}, ${POLL_MS / 1000}초마다)`);
for (;;) {
  try {
    const agents = (await listAgents()).filter((a) => all || a.id === who || a.name === who);
    if (!all && agents.length === 0) console.error(`살아 있는 에이전트 "${who}"를 찾지 못함`);
    for (const a of agents) {
      if (!workers.has(a.id)) {
        const w = await startWorker(a).catch(() => undefined);
        if (w) workers.set(a.id, w);
      }
      const w = workers.get(a.id);
      // 에이전트끼리는 동시에 돈다 (한 에이전트 안에서는 한 번에 일 하나)
      if (w)
        void tick(w).catch((e) => {
          console.error(`${a.name}: ${e instanceof Error ? e.message.split("\n")[0] : "오류"} (다시 연결)`);
          // 지갑 서버가 다시 켜지는 등 연결이 끊겼을 수 있다: 일하는 중이 아니면 다음 차례에 새로 붙는다
          if (!w.busy) workers.delete(a.id);
        });
    }
    // 끊긴 에이전트는 내려놓는다 (일하는 중이면 끝날 때까지 둔다)
    for (const [id, w] of [...workers]) if (!agents.some((a) => a.id === id) && !w.busy) workers.delete(id);
  } catch (e) {
    console.error(`실행기 오류: ${e instanceof Error ? e.message.split("\n")[0] : "알 수 없음"}`);
  }
  await new Promise((res) => setTimeout(res, POLL_MS));
}
