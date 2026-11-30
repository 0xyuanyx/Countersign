import { describe, expect, it } from "vitest";
import { codexMcpOffArgs } from "./codex.js";

describe("codex 실행: 전역 MCP 서버는 끄고 실행기 주소만 남긴다", () => {
  it("다른 에이전트 지갑·결제 도구를 모두 끈다 (하위 표는 이름으로 세지 않음)", () => {
    const toml = `
model = "x"
[mcp_servers.countersign]
command = "tsx"
[mcp_servers.countersign.env]
A = "1"
[mcp_servers.countersign-agent-5]
url = "http://127.0.0.1:7440/mcp/tok"
[mcp_servers.q402]
command = "q"
[mcp_servers."quoted_name"]
url = "u"
[mcp_servers.cs_runner]
url = "keep"
`;
    expect(codexMcpOffArgs(toml)).toEqual([
      "-c", "mcp_servers.countersign.enabled=false",
      "-c", "mcp_servers.countersign-agent-5.enabled=false",
      "-c", "mcp_servers.q402.enabled=false",
      "-c", "mcp_servers.quoted_name.enabled=false",
    ]);
  });
  it("설정이 없으면 아무것도 안 붙인다", () => {
    expect(codexMcpOffArgs("")).toEqual([]);
  });
});
