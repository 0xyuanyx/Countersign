import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { makeVaultGate, type VaultPort, type VaultState } from "./vault-limit.js";

const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const VAULT = "0x62aeE9C85Ef57Be211fd535af3ed223aeb55897E" as const;
const SINK = "0x000000000000000000000000000000000000dEaD" as const;
const TX = `0x${"ab".repeat(32)}` as const;

function port(over: Partial<VaultState> = {}, spend: { success?: boolean; throws?: boolean; readThrows?: boolean } = {}) {
  const calls: bigint[] = [];
  const p: VaultPort = {
    async read() {
      if (spend.readThrows) throw new Error("rpc down");
      return { block: 100n, paused: false, perTxLimit: 5_000_000n, remainingToday: 7_000_000n, agent: account.address, decimals: 6, ...over };
    },
    async spend(_a, _s, amount) {
      if (spend.throws) throw new Error("rpc down");
      calls.push(amount);
      return { tx: TX, success: spend.success ?? true };
    },
  };
  return { p, calls };
}

describe("체인 위 금고 한도", () => {
  it("한도 안이면 금고에서 차감한 뒤 통과", async () => {
    const { p, calls } = port();
    const r = await makeVaultGate({ vault: VAULT, sink: SINK, port: p })(account, 2_000_000n, "o1");
    expect(r).toMatchObject({ ok: true, spendTx: TX, block: "100" });
    expect(calls).toEqual([2_000_000n]);
  });
  it.each([
    ["1회 한도 초과", {}, 6_000_000n],
    ["오늘 남은 한도 초과", { remainingToday: 1_000_000n }, 2_000_000n],
    ["정지", { paused: true }, 1_000_000n],
    ["다른 에이전트", { agent: "0x0000000000000000000000000000000000000001" as const }, 1_000_000n],
    ["소수점 다름", { decimals: 18 }, 1_000_000n],
  ])("%s → 차감 거래 없이 거부", async (_n, over, amount) => {
    const { p, calls } = port(over);
    const r = await makeVaultGate({ vault: VAULT, sink: SINK, port: p })(account, amount, "o1");
    expect(r).toMatchObject({ ok: false, code: "ONCHAIN_LIMIT", step: "chain" });
    expect(calls).toEqual([]);
  });
  it("읽기 실패·차감 실패·차감 거부면 서명하지 않는다", async () => {
    for (const s of [{ readThrows: true }, { throws: true }, { success: false }]) {
      const r = await makeVaultGate({ vault: VAULT, sink: SINK, port: port({}, s).p })(account, 1_000_000n, "o1");
      expect(r).toMatchObject({ ok: false, code: "ONCHAIN_LIMIT" });
    }
  });
});
