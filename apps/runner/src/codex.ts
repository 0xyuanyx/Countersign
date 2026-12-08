import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Codex 전역 설정(~/.codex/config.toml)에 등록된 MCP 서버를 이 실행에서는 모두 끈다.
 * 사용자가 다른 에이전트 지갑(countersign-agent-5 등)이나 결제 도구를 전역에 등록해 두었으면, 맡긴 일의 에이전트가
 * 그 도구로 다른 지갑에서 결제하거나 일을 끝낼 수 있었다 (12/1 실제로 다른 에이전트의 finish_task를 부름).
 * 실행기 주소(keep)만 남긴다.
 */
export function codexMcpOffArgs(configText: string, keep = "cs_runner"): string[] {
  const names = new Set<string>();
  for (const m of configText.matchAll(/^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]\s*$/gm)) names.add((m[1] ?? m[2])!);
  return [...names].filter((n) => n !== keep && /^[A-Za-z0-9_-]+$/.test(n)).flatMap((n) => ["-c", `mcp_servers.${n}.enabled=false`]);
}

export function readCodexConfig(env: NodeJS.ProcessEnv = process.env): string {
  try {
    return readFileSync(join(env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"), "utf8");
  } catch {
    return "";
  }
}
