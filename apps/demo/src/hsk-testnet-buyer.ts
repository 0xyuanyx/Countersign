#!/usr/bin/env -S npx tsx
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { walletFromEnv } from "../../wallet-mcp/src/setup.js";

/**
 * HSK 테스트넷(133) 실결제 구매자 (LLM 없음). apps/demo/hsk-testnet.sh pay|reconcile 이 부른다.
 * pay: 에이전트와 같은 방식으로 지갑 MCP(stdio)를 띄워 판매처에서 한 건 사고 납품까지 받는다.
 * reconcile: 확인 중인 결제를 HSP·체인에서 다시 확인한다 (finalized면 signer가 증거를 기록).
 * 출력은 공개값만 (주소, 주문·결제 번호, tx).
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const [mode, sku = "market-overview"] = process.argv.slice(2);

if (mode === "reconcile") {
  const { wallet } = await walletFromEnv();
  const n = await wallet.reconcile();
  console.log(`다시 확인한 결제 ${n}건`);
  for (const e of await wallet.getHistory(5)) console.log(JSON.stringify(e));
  process.exit(0);
}
if (mode !== "pay") {
  console.error("사용법: hsk-testnet-buyer.ts pay [sku] | reconcile");
  process.exit(1);
}

const seller = process.env.COUNTERSIGN_HSK_SELLER || "http://127.0.0.1:7439";
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
const client = new Client({ name: "hsk-testnet-buyer", version: "0" });
await client.connect(
  new StdioClientTransport({ command: join(root, "node_modules/.bin/tsx"), args: [join(root, "apps/wallet-mcp/src/main.ts")], env, stderr: "inherit" }),
);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse((r.content as { text: string }[])[0]!.text) as Record<string, any>;
};
const post = async (url: string, body: unknown) => {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};

const pol = await call("get_policy");
console.log(`지갑: ${pol.agent} · 건당 ${pol.per_tx_max}`);
const bal = await call("get_balance");
console.log(`계정 ${bal.account} · 잔액 ${JSON.stringify(bal.balances)}`);

const offer = await post(`${seller}/orders`, { sku });
if (offer.status !== 200 && offer.status !== 201) {
  console.error(`주문 실패 ${offer.status}: ${JSON.stringify(offer.json)}`);
  process.exit(1);
}
const o = offer.json;
console.log(`판매처 말: ${o.item} ${o.price} USDC → ${o.pay_to} 체인 ${o.chain_id} (주문 ${o.order_ref})`);
const pay = await call("pay_order", { order_ref: o.order_ref, intent: { purpose: o.item, max_amount: o.price, seller: o.seller } });
if (!pay.ok) {
  console.log(`✗ 거부 ${pay.code} (${pay.step}): ${pay.reason}`);
  await client.close();
  process.exit(2);
}
console.log(`✓ 결제 ${pay.amount} USDC · ${pay.hsp_status} · payment ${pay.payment_id}`);
if (pay.tx_hash) console.log(`  tx ${pay.tx_hash}`);
if (pay.explorer_url) console.log(`  ${pay.explorer_url}`);
const d = await post(`${seller}/deliver`, { order_ref: o.order_ref, payment_id: pay.payment_id });
console.log(`납품 ${d.status}${d.json.verified_by ? ` (확인: ${d.json.verified_by})` : ""}`);
await client.close();
