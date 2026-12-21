import { describe, expect, it } from "vitest";
import {
  SNATCHERS_ERROR_BY_CODE,
  SNATCHERS_IDL,
  SnatchersErrorCode,
  SnatchersProgramError,
  isSnatchersError,
  parseSnatchersError,
} from "../index.js";

describe("Typed Snatchers program errors", () => {
  it("registers every error from the bundled IDL", () => {
    const idlErrors = SNATCHERS_IDL.errors ?? [];
    expect(idlErrors.length).toBeGreaterThan(0);
    expect(SNATCHERS_ERROR_BY_CODE.size).toBe(idlErrors.length);

    for (const entry of idlErrors) {
      expect(SnatchersErrorCode[entry.name as keyof typeof SnatchersErrorCode]).toBe(entry.code);
    }
  });

  it("parses InstructionError Custom codes, hex errors, Anchor logs, and AnchorError objects", () => {
    const fromInstructionErr = parseSnatchersError({
      InstructionError: [0, { Custom: SnatchersErrorCode.DoorLocked }],
    });
    expect(isSnatchersError(fromInstructionErr, "DoorLocked")).toBe(true);
    expect(fromInstructionErr?.code).toBe(6002);

    const fromHex = parseSnatchersError(
      new Error("Simulation failed: custom program error: 0x1788"), // 6024 = StaleMove
    );
    expect(isSnatchersError(fromHex, "StaleMove")).toBe(true);

    const fromLogs = parseSnatchersError(new Error("SendTransactionError"), {
      signature: "abc",
      logs: [
        "Program DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry invoke [1]",
        "Program log: AnchorError occurred. Error Code: InWall. Error Number: 6001. Error Message: Movement crosses a wall or leaves the arena.",
      ],
    });
    expect(fromLogs).toBeInstanceOf(SnatchersProgramError);
    expect(fromLogs?.errorName).toBe("InWall");
    expect(fromLogs?.signature).toBe("abc");

    const fromAnchorObj = parseSnatchersError({
      error: { errorCode: { code: "TooFast", number: 6000 } },
    });
    expect(isSnatchersError(fromAnchorObj, "TooFast")).toBe(true);

    expect(parseSnatchersError(new Error("ECONNRESET"))).toBeNull();
  });

  it("does not attribute another program's custom error to Snatchers", () => {
    const other = "Other111111111111111111111111111111111111111";
    const logs = [
      "Program DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry invoke [1]",
      `Program ${other} invoke [2]`,
      "Program log: AnchorError occurred. Error Code: Foo. Error Number: 6000. Error Message: Foo.",
      `Program ${other} failed: custom program error: 0x1770`,
      "Program DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry failed: custom program error: 0x1770",
    ];
    expect(parseSnatchersError({ InstructionError: [0, { Custom: 6000 }] }, { logs })).toBeNull();
    const own = logs.filter((line) => !line.includes(other));
    expect(
      parseSnatchersError({ InstructionError: [0, { Custom: 6000 }] }, { logs: own })?.errorName,
    ).toBe("TooFast");
  });
});
