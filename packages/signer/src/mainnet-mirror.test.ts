import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { REGISTRY_ABI } from "./evidence.js";
import { MirrorCursor, SMOKE_PAYEE, mirrorCall, pollOnce, type MirrorAuthorization, type SourceCall, type TargetPort } from "./mainnet-mirror.js";

const AGENT = "0xd5C4fE4617B15F03A6Ead16B1fC7c6460EF9c153" as Address;
const SELLER = "0x06cC1D4B927c0e584C542B21eE65F366b6B819C9" as Address;
const PH = `0x${"aa".repeat(32)}` as Hex;
const h = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

function auth(to: Address = SELLER): MirrorAuthorization {
  return {
    token: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    payChainId: 11155111n,
    name: "USDC",
    version: "2",
    from: AGENT,
    to,
    value: 500_000n,
    validAfter: 0n,
    validBefore: 2_000_000_000n,
    nonce: h(9),
  };
}
const regCall = (n: number, block: bigint): SourceCall => ({
  hash: h(n),
  block,
  index: 0,
  input: encodeFunctionData({ abi: REGISTRY_ABI, functionName: "registerAgent", args: [AGENT, PH] }),
});
const recCall = (n: number, block: bigint, order: Hex, to?: Address): SourceCall => ({
  hash: h(n),
  block,
  index: 1,
  input: encodeFunctionData({ abi: REGISTRY_ABI, functionName: "record", args: [order, auth(to), "0x1234", h(77)] }),
});

function fakeTarget(opts: { failRecordOnce?: boolean } = {}) {
  const policy = new Map<string, Hex>();
  const recorded = new Set<string>();
  const sent: string[] = [];
  let fail = opts.failRecordOnce ?? false;
  const t: TargetPort = {
    recorded: async (o) => recorded.has(o),
    policyHashOf: async (a) => policy.get(a) ?? (`0x${"00".repeat(32)}` as Hex),
    async registerAgent(a, ph) {
      policy.set(a, ph);
      sent.push(`register:${a}`);
      return h(1000 + sent.length);
    },
    async record(args) {
      if (fail) {
        fail = false;
        throw new Error("rpc down");
      }
      expect(args[1].to).toBe(SELLER); // 원본 서명 값을 그대로 넘긴다
      expect(args[2]).toBe("0x1234");
      recorded.add(args[0]);
      sent.push(`record:${args[0]}`);
      return h(2000 + sent.length);
    },
  };
  return { t, sent, recorded };
}

describe("mainnet mirror", () => {
  it("registerAgent·record를 그대로 옮기고, 두 번째는 건너뛴다 (멱등)", async () => {
    const { t, sent } = fakeTarget();
    expect((await mirrorCall(regCall(1, 10n), t)).kind).toBe("sent");
    expect((await mirrorCall(recCall(2, 10n, h(5)), t)).kind).toBe("sent");
    expect(await mirrorCall(regCall(1, 10n), t)).toMatchObject({ kind: "skipped", reason: "already" });
    expect(await mirrorCall(recCall(2, 10n, h(5)), t)).toMatchObject({ kind: "skipped", reason: "already" });
    expect(sent).toEqual([`register:${AGENT}`, `record:${h(5)}`]);
  });

  it("연기 테스트(수취인 0x…dEaD)와 모르는 호출은 옮기지 않는다", async () => {
    const { t, sent } = fakeTarget();
    expect(await mirrorCall(recCall(3, 10n, h(6), SMOKE_PAYEE), t)).toMatchObject({ kind: "skipped", reason: "smoke" });
    expect(await mirrorCall({ hash: h(4), block: 10n, index: 0, input: "0xdeadbeef" }, t)).toMatchObject({ kind: "skipped", reason: "unknown" });
    expect(sent).toEqual([]);
  });

  it("구간이 끝나야 커서가 넘어가고, 실패한 구간은 다음 바퀴에 다시 본다", async () => {
    const { t, sent } = fakeTarget({ failRecordOnce: true });
    const calls = [regCall(1, 105n), recCall(2, 105n, h(5))];
    const asked: string[] = [];
    const source = {
      latestBlock: async () => 112n,
      calls: async (from: bigint, to: bigint) => {
        asked.push(`${from}-${to}`);
        return calls.filter((c) => c.block >= from && c.block <= to);
      },
    };
    const cursor = new MirrorCursor(join(mkdtempSync(join(tmpdir(), "cs-mirror-")), "c.json"));
    const deps = { source, target: t, cursor, startBlock: () => 100n, chunk: 5n, lag: 2n };
    await expect(pollOnce(deps)).rejects.toThrow("rpc down");
    expect(asked[0]).toBe("100-104");
    expect(cursor.get()).toBe(105n); // 빈 첫 구간은 끝났으니 넘어감, 실패한 105-109 구간은 그대로
    expect(sent).toEqual([`register:${AGENT}`]);
    const r = await pollOnce(deps);
    expect(r).toMatchObject({ sent: 1, skipped: 1, next: 111n }); // 최신 112 - lag 2 = 110까지
    expect(sent).toEqual([`register:${AGENT}`, `record:${h(5)}`]);
    expect(cursor.get()).toBe(111n);
  });
});
