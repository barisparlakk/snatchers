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
    const tracker = new MoveSequenceTracker(() => 0n);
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
    const tracker = new MoveSequenceTracker(() => 0n);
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

  it("starts above the sequences sent before a reload or restart", () => {
    const [room] = findRoomPda(1);
    const [player] = findPlayerPda(room, Keypair.generate().publicKey);
    vi.useFakeTimers();
    try {
      const before = new MoveSequenceTracker();
      let last = 0n;
      for (let i = 0; i < 100; i++) last = before.next(room, player);
      vi.advanceTimersByTime(1);
      expect(new MoveSequenceTracker().next(room, player)).toBeGreaterThan(last);
    } finally {
      vi.useRealTimers();
    }
  });

  it("submits moves in sequence order when callers don't await them", async () => {
    const kp = Keypair.generate();
    const [room] = findRoomPda(43);
    const sent: string[] = [];
    let signatures = 0;
    // The first move signs slowest, which used to let later moves overtake it.
    const signer: TransactionSigner = {
      publicKey: kp.publicKey,
      signTransaction: async (tx) => {
        await new Promise((resolve) => setTimeout(resolve, signatures++ === 0 ? 20 : 0));
        if (tx instanceof Transaction) tx.partialSign(kp);
        return tx;
      },
    };
    const releases: (() => void)[] = [];
    const conn = {
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: makeFakeBlockhash(),
        lastValidBlockHeight: 500,
      })),
      sendRawTransaction: vi.fn(async (raw: Buffer) => {
        const decoded = getSnatchersCoder().instruction.decode(
          Transaction.from(raw).instructions[0]!.data,
        );
        sent.push(String((decoded?.data as { clientSequence: unknown }).clientSequence));
        // No response arrives until all three are out: a slow round trip must not block the queue.
        await new Promise<void>((resolve) => releases.push(resolve));
        return "sig";
      }),
    } as unknown as Connection;
    const sequenceTracker = new MoveSequenceTracker(() => 0n);

    const moves = [1, 2, 3].map((x) =>
      sendMove({ connection: conn, signer, room, x, y: 1, sequenceTracker }),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    releases.forEach((release) => release());

    expect((await Promise.all(moves)).map((move) => move.clientSequence)).toEqual([1n, 2n, 3n]);
    expect(sent).toEqual(["1", "2", "3"]);
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(1);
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
        instructions: buildEndRoundIx({
          payer: customSigner.publicKey,
          room,
          seatAccounts: [],
          crankScheduled: false,
        }),
      }),
    ).rejects.toMatchObject({
      name: "SnatchersProgramError",
      errorName: "RoundStillRunning",
      code: SnatchersErrorCode.RoundStillRunning,
    });

    expect(customSigner.signTransaction).toHaveBeenCalledTimes(1);
  });

  it("sends the same bytes again until a dropped transaction confirms", async () => {
    vi.useFakeTimers();
    try {
      const raws: Uint8Array[] = [];
      const connection = {
        getLatestBlockhash: async () => ({
          blockhash: makeFakeBlockhash(),
          lastValidBlockHeight: 100,
        }),
        sendRawTransaction: vi.fn(async (raw: Uint8Array) => {
          raws.push(raw);
          if (raws.length === 2) throw new Error("node is behind");
          return "sig";
        }),
        confirmTransaction: () =>
          new Promise((resolve) => setTimeout(() => resolve({ value: { err: null } }), 5_000)),
      } as unknown as Connection;
      const signer = createKeypairSigner(Keypair.generate());
      const sent = sendAndConfirm({
        connection,
        signer,
        instructions: buildEndRoundIx({
          payer: signer.publicKey,
          room: 7,
          seatAccounts: [],
          crankScheduled: false,
        }),
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await sent;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(raws).toHaveLength(3);
      expect(new Set(raws).size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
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
        sequenceTracker: new MoveSequenceTracker(() => 0n),
      }),
    ).rejects.toBeInstanceOf(SnatchersProgramError);
  });

  it("rejects an explicit client_sequence at or below the last issued one before signing", async () => {
    const kp = Keypair.generate();
    const signer = createKeypairSigner(kp);
    const signSpy = vi.spyOn(signer, "signTransaction");
    const [room] = findRoomPda(43);
    const tracker = new MoveSequenceTracker(() => 0n);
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
