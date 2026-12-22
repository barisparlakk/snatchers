import { Keypair, SendTransactionError, SystemProgram } from "@solana/web3.js";
import { createKeypairSigner, SNATCHERS_MARKET_PROGRAM_ID } from "sdk";
import { describe, expect, it, vi } from "vitest";
import { encodeBase58 } from "./base58";
import {
  classifyChainError,
  oneAtATime,
  sendInstruction,
  type SendConnection,
  type TxOutcome,
} from "./send";

const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MARKET = SNATCHERS_MARKET_PROGRAM_ID.toBase58();
const SYSTEM = SystemProgram.programId.toBase58();
const BLOCKHASH = Keypair.generate().publicKey.toBase58();

const PRICE_MISMATCH = {
  err: { InstructionError: [0, { Custom: 6009 }] },
  logs: [
    `Program ${MARKET} invoke [1]`,
    "Program log: AnchorError thrown. Error Code: PriceMismatch. Error Number: 6009. Error Message: x.",
    `Program ${MARKET} failed: custom program error: 0x1779`,
  ],
};

function setup(overrides: Record<string, unknown> = {}) {
  const keypair = Keypair.generate();
  const signer = createKeypairSigner(keypair);
  const signTransaction = vi.spyOn(signer, "signTransaction");
  const connection = {
    getGenesisHash: vi.fn(async () => DEVNET),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 100 })),
    simulateTransaction: vi.fn(async () => ({ value: { err: null, logs: [] } })),
    sendRawTransaction: vi.fn(async () => "ignored"),
    getSignatureStatuses: vi.fn(async () => ({
      value: [{ err: null, confirmationStatus: "confirmed" }],
    })),
    getBlockHeight: vi.fn(async () => 50),
    getTransaction: vi.fn(async () => null),
    ...overrides,
  };
  let clock = 0;
  const send = () =>
    sendInstruction({
      connection: connection as unknown as SendConnection,
      cluster: "devnet",
      signer,
      instruction: SystemProgram.transfer({
        fromPubkey: keypair.publicKey,
        toPubkey: keypair.publicKey,
        lamports: 1,
      }),
      wait: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
  return { connection, signTransaction, send };
}

describe("sendInstruction", () => {
  it("simulates, signs once, sends once and returns the signature", async () => {
    const { connection, signTransaction, send } = setup();
    const outcome = await send();
    expect(outcome.ok).toBe(true);
    expect(connection.simulateTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      signTransaction.mock.invocationCallOrder[0]!,
    );
    expect(signTransaction).toHaveBeenCalledTimes(1);
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(connection.getSignatureStatuses).toHaveBeenCalledWith(
      [outcome.signature],
      expect.anything(),
    );
  });

  it("refuses an RPC that serves mainnet before anything is signed", async () => {
    const { signTransaction, send } = setup({
      getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    });
    expect(await send()).toEqual({ ok: false, kind: "wrong-cluster" });
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("reports a price change found by the simulation without opening the wallet", async () => {
    const { signTransaction, send } = setup({
      simulateTransaction: async () => ({ value: PRICE_MISMATCH }),
    });
    expect(await send()).toEqual({ ok: false, kind: "price-changed" });
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("reports a price change that happens after signing", async () => {
    const { send } = setup({
      getSignatureStatuses: async () => ({
        value: [{ err: PRICE_MISMATCH.err, confirmationStatus: "confirmed" }],
      }),
      getTransaction: async () => ({ meta: { logMessages: PRICE_MISMATCH.logs } }),
    });
    expect(await send()).toMatchObject({ ok: false, kind: "price-changed" });
  });

  it("sends nothing when the person declines", async () => {
    const { connection, signTransaction, send } = setup();
    signTransaction.mockRejectedValueOnce({ code: 4001, message: "User rejected the request." });
    expect(await send()).toEqual({ ok: false, kind: "rejected" });
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("reports an expired blockhash refused by the RPC", async () => {
    const { send } = setup({
      sendRawTransaction: async () => {
        throw new SendTransactionError({
          action: "simulate",
          signature: "",
          transactionMessage: "Transaction simulation failed: Blockhash not found",
        });
      },
    });
    expect(await send()).toEqual({ ok: false, kind: "expired" });
  });

  it("reports a dropped transaction as expired only after its last valid block", async () => {
    const heights = [90, 101];
    const { connection, send } = setup({
      getSignatureStatuses: vi.fn(async () => ({ value: [null] })),
      getBlockHeight: vi.fn(async () => heights.shift() ?? 101),
    });
    expect(await send()).toMatchObject({ ok: false, kind: "expired" });
    expect(connection.getSignatureStatuses).toHaveBeenLastCalledWith(expect.anything(), {
      searchTransactionHistory: true,
    });
  });

  it("keeps watching when the send response is lost, and finds the landed transaction", async () => {
    const { connection, send } = setup({
      sendRawTransaction: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    });
    expect((await send()).ok).toBe(true);
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(1);
  });

  it("says the result is unknown when the RPC never answers after sending", async () => {
    const { send } = setup({
      getSignatureStatuses: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const outcome = await send();
    expect(outcome).toMatchObject({ ok: false, kind: "unconfirmed" });
    expect(outcome.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
  });

  it("reports an unreachable RPC before signing as nothing sent", async () => {
    const { send } = setup({ getLatestBlockhash: () => Promise.reject(new Error("offline")) });
    expect(await send()).toEqual({ ok: false, kind: "network" });
  });
});

describe("classifyChainError", () => {
  it("recognises missing funds in each form Solana reports it", () => {
    for (const [err, logs] of [
      ["AccountNotFound", []],
      ["InvalidAccountForFee", []],
      ["InsufficientFundsForFee", []],
      [{ InsufficientFundsForRent: { account_index: 0 } }, []],
      [
        { InstructionError: [0, { Custom: 1 }] },
        [
          `Program ${MARKET} invoke [1]`,
          `Program ${SYSTEM} invoke [2]`,
          "Transfer: insufficient lamports 10, need 500",
          `Program ${SYSTEM} failed: custom program error: 0x1`,
        ],
      ],
    ] as const) {
      expect(classifyChainError(err, logs).kind).toBe("insufficient-funds");
    }
    expect(classifyChainError("ProgramAccountNotFound").kind).toBe("program");
  });

  it("recognises a listing that was sold or cancelled", () => {
    const logs = [
      `Program ${MARKET} invoke [1]`,
      "Program log: AnchorError caused by account: listing. Error Code: AccountNotInitialized. Error Number: 3012. Error Message: x.",
      `Program ${MARKET} failed: custom program error: 0xbc4`,
    ];
    expect(classifyChainError({ InstructionError: [0, { Custom: 3012 }] }, logs).kind).toBe(
      "listing-gone",
    );
  });

  it("doesn't take the same error number of another program for a price change", () => {
    const other = Keypair.generate().publicKey.toBase58();
    const logs = [
      `Program ${other} invoke [1]`,
      `Program ${other} failed: custom program error: 0x1779`,
    ];
    expect(classifyChainError(PRICE_MISMATCH.err, logs).kind).toBe("program");
  });
});

describe("oneAtATime", () => {
  it("refuses a second submission until the first settles", async () => {
    let finish: (outcome: TxOutcome) => void = () => undefined;
    const inner = vi.fn(() => new Promise<TxOutcome>((resolve) => (finish = resolve)));
    const submit = oneAtATime(inner);
    const first = submit();
    expect(await submit()).toEqual({ ok: false, kind: "busy" });
    finish({ ok: false, kind: "rejected" });
    await first;
    void submit();
    expect(inner).toHaveBeenCalledTimes(2);
  });
});

describe("encodeBase58", () => {
  it("matches the base58 of PublicKey, including leading zeros", () => {
    const { publicKey } = Keypair.generate();
    expect(encodeBase58(publicKey.toBytes())).toBe(publicKey.toBase58());
    expect(encodeBase58(SystemProgram.programId.toBytes())).toBe(SYSTEM);
  });
});
