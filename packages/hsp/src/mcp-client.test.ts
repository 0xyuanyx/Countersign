import { describe, expect, it } from "vitest";
import { adaptChainConfig, adaptOrder } from "./mcp-client.js";

describe("adaptChainConfig", () => {
  it("HSP QA 실제 모양(networks + 바깥 tokens)을 체인별 eip3009 토큰으로 나눈다", () => {
    const cfg = adaptChainConfig({
      networks: [
        { chain_id: 11155111, name: "sepolia", is_testnet: true },
        { chain_id: 133, name: "hashkey-testnet", is_testnet: true },
      ],
      tokens: [
        { chain_id: 11155111, address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", symbol: "USDC", decimals: 6, payment_protocol: "eip3009" },
        { chain_id: 11155111, address: "0xff5588b3b38dff1b4b49bfdcbf985e84d8751a0e", symbol: "USDT", decimals: 6, payment_protocol: "permit2" },
        { chain_id: 133, address: "0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6", symbol: "USDC", decimals: 6, payment_protocol: "eip3009" },
      ],
    });
    const sepolia = cfg.chains.find((c) => c.chain_id === 11155111)!;
    expect(sepolia.name).toBe("sepolia");
    expect(sepolia.tokens).toEqual({ USDC: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" });
    expect(cfg.chains.find((c) => c.chain_id === 133)!.tokens.USDC).toBe("0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6");
  });
});

describe("adaptOrder", () => {
  const live = {
    cartmandate: { contents: { cart_expiry: "2026-11-30T03:11:55.713Z", merchant_name: "Countersign" } },
    gas_fee_configs: [{ gas_fee_advanced: false, network: "sepolia" }],
    method_data: [
      { amount_raw: "10000", chain_id: 11155111, coin: "USDC", contract_address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", network: "sepolia", pay_to: "0x928CED58e2b79aA60ACd3Df2F3cA2037C92E1978" },
    ],
    payment_request_id: "cs-x",
    status: "payment-required",
  };
  it("HSP QA 실제 모양(method_data·cart_expiry·gas_fee_configs)을 읽는다", () => {
    expect(adaptOrder("flow-1", live)).toEqual({
      order_ref: "flow-1",
      payment_request_id: "cs-x",
      pay_to: "0x928CED58e2b79aA60ACd3Df2F3cA2037C92E1978",
      amount: "10000",
      chain_id: 11155111,
      token: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      expires_at: Math.floor(Date.parse("2026-11-30T03:11:55.713Z") / 1000),
      gas_fee_advanced: false,
      status: "payment-required",
    });
  });
  it("결제 방법이 둘 이상이면 채우지 않는다", () => {
    expect(adaptOrder("flow-1", { ...live, method_data: [live.method_data[0], live.method_data[0]] })).toEqual({ order_ref: "flow-1" });
  });
});
