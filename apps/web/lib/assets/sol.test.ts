import { describe, expect, it } from "vitest";
import { formatLamports, parseSolToLamports } from "./sol";

describe("parseSolToLamports", () => {
  it.each([
    ["1", 1_000_000_000n],
    ["0.5", 500_000_000n],
    [".5", 500_000_000n],
    ["2.", 2_000_000_000n],
    [" 007.25 ", 7_250_000_000n],
    ["0.000000001", 1n],
    // 0.1 + 0.2 style float errors would show up here.
    ["4.350000001", 4_350_000_001n],
    ["18446744073.709551615", 18_446_744_073_709_551_615n],
  ])("parses %j exactly", (input, lamports) => {
    expect(parseSolToLamports(input)).toEqual({ ok: true, lamports });
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["0", "zero"],
    ["0.000", "zero"],
    ["1.0000000001", "too-many-decimals"],
    ["18446744073.709551616", "too-large"],
    ["9".repeat(5000), "too-large"],
    ["0,5", "comma"],
    [".", "not-a-number"],
    ["-1", "not-a-number"],
    ["1e3", "not-a-number"],
    ["0x10", "not-a-number"],
    ["1.2.3", "not-a-number"],
    ["NaN", "not-a-number"],
  ])("rejects %j", (input, error) => {
    expect(parseSolToLamports(input)).toEqual({ ok: false, error });
  });
});

describe("formatLamports", () => {
  it("keeps every digit and drops trailing zeros", () => {
    expect(formatLamports(1n)).toBe("0.000000001");
    expect(formatLamports(1_250_000_000n)).toBe("1.25");
    expect(formatLamports(1_234_567_000_000_000n)).toBe("1,234,567");
    expect(formatLamports(18_446_744_073_709_551_615n)).toBe("18,446,744,073.709551615");
  });
});
