import { createServer } from "node:http";
import { KNOWN_USDC, serveMockHsp, type HspConfig } from "@countersign/hsp";
import { expect, it } from "vitest";
import { createPaymentStatus } from "./payment-status.js";
import { listenOwnerApi } from "./server.js";

const config = (mcpUrl: string, payChainId = 133): HspConfig => ({ mode: "mcp", mcpUrl, payChainId, merchantName: "Countersign" });

it("MCP에서 설정한 체인의 USDC를 확인해야 HSP 결제가 준비됐다고 표시한다", async () => {
  const hsp = await serveMockHsp({ chainId: 133, token: KNOWN_USDC[133]!, tokenName: "USD Coin" });
  try {
    await expect(createPaymentStatus(() => config(hsp.url))()).resolves.toEqual({ state: "ready", chainId: 133 });
    await expect(createPaymentStatus(() => config(hsp.url, 11155111))()).resolves.toEqual({ state: "unavailable" });
  } finally {
    await hsp.close();
  }
});

it("준비됨은 잠깐 저장해서 접수마다 HSP에 다시 붙지 않는다", async () => {
  const hsp = await serveMockHsp({ chainId: 133, token: KNOWN_USDC[133]!, tokenName: "USD Coin" });
  const status = createPaymentStatus(() => config(hsp.url));
  await expect(status()).resolves.toEqual({ state: "ready", chainId: 133 });
  await hsp.close();
  await expect(status()).resolves.toEqual({ state: "ready", chainId: 133 });
});

it.each([
  ["Access denied: this IP address is not allowlisted", "ip_blocked"],
  ["Forbidden", "ip_blocked"],
])("403 응답(%s)은 IP 허용 목록 안내로 표시하고 반복 접속을 피한다", async (message, expected) => {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.writeHead(403).end(message);
  });
  const url = await listenOwnerApi(server, 0);
  try {
    const status = createPaymentStatus(() => config(url));
    await expect(status()).resolves.toEqual({ state: expected });
    await expect(status()).resolves.toEqual({ state: expected });
    expect(hits).toBe(1);
  } finally {
    server.close();
  }
});

it("403이 아닌 거절은 연결 실패로 표시한다", async () => {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.writeHead(500).end("boom");
  });
  const url = await listenOwnerApi(server, 0);
  try {
    const status = createPaymentStatus(() => config(url));
    await expect(status()).resolves.toEqual({ state: "unavailable" });
    await expect(status()).resolves.toEqual({ state: "unavailable" });
    expect(hits).toBe(1);
  } finally {
    server.close();
  }
});
