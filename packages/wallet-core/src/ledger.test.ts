import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileSpendLedger } from "./state.js";

describe("FileSpendLedger", () => {
  it("같은 파일을 쓰는 다른 객체(다른 프로세스)의 기록도 본다: 일일 한도·중복 결제가 계정 단위로 지켜진다", () => {
    const path = join(mkdtempSync(join(tmpdir(), "cs-ledger-")), "l.jsonl");
    const a = new FileSpendLedger(path);
    const b = new FileSpendLedger(path);
    a.record("o1", 500_000n, 100);
    expect(b.isPaid("o1")).toBe(true);
    expect(b.spentSince(0)).toBe(500_000n);
    expect(() => b.record("o1", 1n, 101)).toThrow();
    b.record("o2", 1n, 102);
    expect(a.spentSince(0)).toBe(500_001n);
  });
});
