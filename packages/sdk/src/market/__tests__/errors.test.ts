import { describe, expect, it } from "vitest";
import {
  MARKET_ERROR_BY_CODE,
  MPL_CORE_PROGRAM_ID,
  MarketErrorCode,
  MarketProgramError,
  SNATCHERS_MARKET_IDL,
  SNATCHERS_MARKET_PROGRAM_ID,
  SNATCHERS_PROGRAM_ID,
  SnatchersErrorCode,
  createSnatchersErrorByCode,
  isMarketError,
  isSnatchersError,
  parseMarketError,
  parseSnatchersError,
} from "../../index.js";

describe("Typed snatchers-market program errors", () => {
  it("registers every error from the bundled market IDL", () => {
    const idlErrors = SNATCHERS_MARKET_IDL.errors ?? [];
    expect(idlErrors.length).toBeGreaterThan(0);
    expect(MARKET_ERROR_BY_CODE.size).toBe(idlErrors.length);

    for (const entry of idlErrors) {
      expect(MarketErrorCode[entry.name as keyof typeof MarketErrorCode]).toBe(entry.code);
    }
  });

  it("parses InstructionError Custom codes, hex errors, Anchor logs, and AnchorError objects", () => {
    const marketId = SNATCHERS_MARKET_PROGRAM_ID.toBase58();

    const fromInstructionErr = parseMarketError({
      InstructionError: [0, { Custom: MarketErrorCode.PriceMismatch }],
    });
    expect(isMarketError(fromInstructionErr, "PriceMismatch")).toBe(true);
    expect(fromInstructionErr?.code).toBe(6009);

    const fromHex = parseMarketError(
      new Error("Simulation failed: custom program error: 0x1775"), // 6005 = BuyerIsSeller
    );
    expect(isMarketError(fromHex, "BuyerIsSeller")).toBe(true);

    const fromLogs = parseMarketError(new Error("SendTransactionError"), {
      signature: "market-sig",
      logs: [
        `Program ${marketId} invoke [1]`,
        "Program log: AnchorError occurred. Error Code: PriceMismatch. Error Number: 6009. Error Message: The listing price does not match the buyer's expected price.",
        `Program ${marketId} failed: custom program error: 0x1779`,
      ],
    });
    expect(fromLogs).toBeInstanceOf(MarketProgramError);
    expect(fromLogs?.errorName).toBe("PriceMismatch");
    expect(fromLogs?.signature).toBe("market-sig");

    // Partial logs with invoke frame (no failed line) belonging to snatchers-market
    const fromInvokeLogs = parseMarketError(new Error("SendTransactionError"), {
      logs: [
        `Program ${marketId} invoke [1]`,
        "Program log: AnchorError occurred. Error Code: InvalidPrice. Error Number: 6000. Error Message: Listing price must be greater than zero.",
      ],
    });
    expect(isMarketError(fromInvokeLogs, "InvalidPrice")).toBe(true);

    const fromAnchorObj = parseMarketError({
      error: { errorCode: { code: "NotAssetOwner", number: 6003 } },
    });
    expect(isMarketError(fromAnchorObj, "NotAssetOwner")).toBe(true);

    expect(parseMarketError(new Error("ECONNRESET"))).toBeNull();
  });

  it("does not parse an overlapping 6000-range error from the main snatchers program as a market error", () => {
    const snatchersId = SNATCHERS_PROGRAM_ID.toBase58();
    const marketId = SNATCHERS_MARKET_PROGRAM_ID.toBase58();

    // Both programs assign code 6000 (TooFast in snatchers, InvalidPrice in snatchers-market)
    expect(SnatchersErrorCode.TooFast).toBe(6000);
    expect(MarketErrorCode.InvalidPrice).toBe(6000);

    // 1. Full logs from main snatchers program with failed line
    const snatchersLogs = [
      `Program ${snatchersId} invoke [1]`,
      "Program log: AnchorError occurred. Error Code: TooFast. Error Number: 6000. Error Message: Move exceeds maximum speed.",
      `Program ${snatchersId} failed: custom program error: 0x1770`,
    ];
    expect(
      parseMarketError({ InstructionError: [0, { Custom: 6000 }] }, { logs: snatchersLogs }),
    ).toBeNull();
    const parsedAsMain = parseSnatchersError(
      { InstructionError: [0, { Custom: 6000 }] },
      { logs: snatchersLogs },
    );
    expect(isSnatchersError(parsedAsMain, "TooFast")).toBe(true);

    // 2. Main snatchers logs without an AnchorError line (raw custom program error 0x1770)
    const rawSnatchersLogs = [
      `Program ${snatchersId} invoke [1]`,
      `Program ${snatchersId} failed: custom program error: 0x1770`,
    ];
    expect(
      parseMarketError({ InstructionError: [0, { Custom: 6000 }] }, { logs: rawSnatchersLogs }),
    ).toBeNull();

    // 3. Partial logs with only invoke frame from main snatchers program (no failed line)
    const partialSnatchersLogs = [
      `Program ${snatchersId} invoke [1]`,
      "Program log: AnchorError occurred. Error Code: InWall. Error Number: 6001. Error Message: Movement crosses a wall or leaves the arena.",
    ];
    expect(
      parseMarketError({ InstructionError: [0, { Custom: 6001 }] }, { logs: partialSnatchersLogs }),
    ).toBeNull();

    // 4. CPI failure inside mpl-core invoked from snatchers-market
    const cpiLogs = [
      `Program ${marketId} invoke [1]`,
      `Program ${MPL_CORE_PROGRAM_ID.toBase58()} invoke [2]`,
      `Program ${MPL_CORE_PROGRAM_ID.toBase58()} failed: custom program error: 0x1771`,
      `Program ${marketId} failed: custom program error: 0x1771`,
    ];
    expect(
      parseMarketError({ InstructionError: [0, { Custom: 6001 }] }, { logs: cpiLogs }),
    ).toBeNull();

    // 5. Multi-instruction tx where snatchers-market succeeded, then snatchers failed with 6000
    const multiIxLogs = [
      `Program ${marketId} invoke [1]`,
      `Program ${marketId} success`,
      `Program ${snatchersId} invoke [1]`,
      `Program ${snatchersId} failed: custom program error: 0x1770`,
    ];
    expect(
      parseMarketError({ InstructionError: [1, { Custom: 6000 }] }, { logs: multiIxLogs }),
    ).toBeNull();

    // 6. AnchorError object or decoded SnatchersProgramError from the main program
    expect(
      parseMarketError({ error: { errorCode: { code: "TooFast", number: 6000 } } }),
    ).toBeNull();
    expect(parseMarketError(createSnatchersErrorByCode(6000))).toBeNull();

    // 7. Conversely, a real snatchers-market error is parsed by parseMarketError and NOT by parseSnatchersError
    const marketLogs = [
      `Program ${marketId} invoke [1]`,
      "Program log: AnchorError occurred. Error Code: InvalidPrice. Error Number: 6000. Error Message: Listing price must be greater than zero.",
      `Program ${marketId} failed: custom program error: 0x1770`,
    ];
    expect(
      parseMarketError({ InstructionError: [0, { Custom: 6000 }] }, { logs: marketLogs })
        ?.errorName,
    ).toBe("InvalidPrice");
    expect(
      parseSnatchersError({ InstructionError: [0, { Custom: 6000 }] }, { logs: marketLogs }),
    ).toBeNull();
  });
});
