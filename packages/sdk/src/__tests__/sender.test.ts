import { Keypair, Transaction, type Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  MoveSequenceTracker,
  SnatchersErrorCode,
  SnatchersProgramError,
  buildEndRoundIx,
  createKeypairSigner,
  findPlayerPda,
  findRoomPda,
  getSnatchersCoder,
  sendAndConfirm,
  sendMove,
  type TransactionSigner,
} from "../index.js";

function makeFakeBlockhash(): string {
  return Keypair.generate().publicKey.toBase58();
}

describe("MoveSequenceTracker and sendMove", () => {
  it("auto-increments strictly increasing u64 sequences independently per (room, player)", () => {
    const tracker = new MoveSequenceTracker();
    const [roomA] = findRoomPda(1);
    const [roomB] = findRoomPda(2);
    const [player1] = findPlayerPda(roomA, Keypair.generate().publicKey);
    const [player2] = findPlayerPda(roomA, Keypair.generate().publicKey);
    const [playerB] = findPlayerPda(roomB, Keypair.generate().publicKey);

    expect(tracker.peek(roomA, player1)).toBe(0n);
    expect(tracker.next(roomA, player1)).toBe(1n);
    expect(tracker.next(roomA, player1)).toBe(2n);
    expect(tracker.next(roomA, player2)).toBe(1n);
    expect(tracker.next(roomB, playerB)).toBe(1n);

    // syncFromOnchain only moves forward, never backward
    expect(tracker.syncFromOnchain(roomA, player1, 10n)).toBe(10n);
    expect(tracker.syncFromOnchain(roomA, player1, 5n)).toBe(10n);
    expect(tracker.next(roomA, player1)).toBe(11n);

    tracker.reset(roomA, player1);
    expect(tracker.peek(roomA, player1)).toBe(0n);
    expect(tracker.peek(roomA, player2)).toBe(1n);
  });

  it("sends fire-and-forget move_player with skipPreflight=true and encoded monotonic client_sequence", async () => {
    const kp = Keypair.generate();
    const signer = createKeypairSigner(kp);
    const [room] = findRoomPda(42);
    const tracker = new MoveSequenceTracker();
    const coder = getSnatchersCoder();

    const capturedRaw: Buffer[] = [];
    const capturedOpts: unknown[] = [];

    const mockConn = {
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: makeFakeBlockhash(),
        lastValidBlockHeight: 500,
      })),
      sendRawTransaction: vi.fn(async (raw: Buffer, opts: unknown) => {
        capturedRaw.push(Buffer.from(raw));
        capturedOpts.push(opts);
        return `move-sig-${capturedRaw.length}`;
      }),
      confirmTransaction: vi.fn(),
    } as unknown as Connection;

    const r1 = await sendMove({
      connection: mockConn,
      signer,
      room,
      x: 100,
      y: 200,
      sequenceTracker: tracker,
    });
    const r2 = await sendMove({
      connection: mockConn,
      signer,
      room,
      x: 112,
      y: 200,
      sequenceTracker: tracker,
      recentBlockhash: makeFakeBlockhash(),
    });

    expect(r1.clientSequence).toBe(1n);
    expect(r2.clientSequence).toBe(2n);
    expect(r1.signature).toBe("move-sig-1");
    expect(r2.signature).toBe("move-sig-2");
    // Fire-and-forget: never awaits confirmation
    expect(mockConn.confirmTransaction).not.toHaveBeenCalled();

    for (let i = 0; i < 2; i++) {
      expect(capturedOpts[i]).toEqual({ skipPreflight: true, maxRetries: 0 });
      const tx = Transaction.from(capturedRaw[i]!);
      expect(tx.instructions).toHaveLength(1);
      const decoded = coder.instruction.decode(tx.instructions[0]!.data);
      expect(decoded?.name).toBe("movePlayer");
      const data = decoded?.data as {
        x: number;
        y: number;
        clientSequence: { toString(): string };
      };
      expect(data.clientSequence.toString()).toBe(String(i + 1));
    }
  });

  it("supports custom TransactionSigner abstraction and decodes SnatchersProgramError in sendAndConfirm", async () => {
    const kp = Keypair.generate();
    const customSigner: TransactionSigner = {
      publicKey: kp.publicKey,
      signTransaction: vi.fn(async (tx) => {
        if (tx instanceof Transaction) {
          tx.partialSign(kp);
        }
        return tx;
      }),
    };
    const [room] = findRoomPda(7);

    const mockConn = {
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: makeFakeBlockhash(),
        lastValidBlockHeight: 100,
      })),
      sendRawTransaction: vi.fn(async () => "sig-failed"),
      confirmTransaction: vi.fn(async () => ({
        value: {
          err: { InstructionError: [0, { Custom: SnatchersErrorCode.RoundStillRunning }] },
        },
      })),
      getTransaction: vi.fn(async () => null),
    } as unknown as Connection;

    await expect(
      sendAndConfirm({
        connection: mockConn,
        signer: customSigner,
        instructions: buildEndRoundIx({ payer: customSigner.publicKey, room }),
      }),
    ).rejects.toMatchObject({
      name: "SnatchersProgramError",
      errorName: "RoundStillRunning",
      code: SnatchersErrorCode.RoundStillRunning,
    });

    expect(customSigner.signTransaction).toHaveBeenCalledTimes(1);
  });

  it("throws typed SnatchersProgramError when sendMove RPC rejects with a custom program error", async () => {
    const signer = createKeypairSigner(Keypair.generate());
    const [room] = findRoomPda(8);
    const mockConn = {
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: makeFakeBlockhash(),
        lastValidBlockHeight: 100,
      })),
      sendRawTransaction: vi.fn(async () => {
        throw new Error("Transaction simulation failed: custom program error: 0x1770");
      }),
    } as unknown as Connection;

    await expect(
      sendMove({
        connection: mockConn,
        signer,
        room,
        x: 50,
        y: 50,
        sequenceTracker: new MoveSequenceTracker(),
      }),
    ).rejects.toBeInstanceOf(SnatchersProgramError);
  });

  it("rejects an explicit client_sequence at or below the last issued one before signing", async () => {
    const kp = Keypair.generate();
    const signer = createKeypairSigner(kp);
    const signSpy = vi.spyOn(signer, "signTransaction");
    const [room] = findRoomPda(43);
    const tracker = new MoveSequenceTracker();
    const mockConn = {
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: makeFakeBlockhash(),
        lastValidBlockHeight: 1,
      })),
      sendRawTransaction: vi.fn(async () => "sig"),
    } as unknown as Connection;
    await sendMove({
      connection: mockConn,
      signer,
      room,
      x: 1,
      y: 1,
      sequenceTracker: tracker,
      clientSequence: 10,
    });
    signSpy.mockClear();
    await expect(
      sendMove({
        connection: mockConn,
        signer,
        room,
        x: 1,
        y: 1,
        sequenceTracker: tracker,
        clientSequence: 9,
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      sendMove({
        connection: mockConn,
        signer,
        room,
        x: 1,
        y: 1,
        sequenceTracker: tracker,
        clientSequence: 10,
      }),
    ).rejects.toThrow(RangeError);
    expect(signSpy).not.toHaveBeenCalled();
    const next = await sendMove({
      connection: mockConn,
      signer,
      room,
      x: 1,
      y: 1,
      sequenceTracker: tracker,
    });
    expect(next.clientSequence).toBe(11n);
  });
});
