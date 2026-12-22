import { BN } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  ConnectionManager,
  DELEGATION_PROGRAM_ID,
  SNATCHERS_PROGRAM_ID,
  buildFinalizeRoomInstruction,
  buildSettleRoundBatchInstructions,
  buildSettlementBatches,
  createKeypairSigner,
  findBasePda,
  findPlayerPda,
  findRoomPda,
  getDelegatedSeatAccounts,
  settleRound,
  type RoomAccount,
} from "../index.js";

function makeRoom(opts: {
  id?: number;
  players: PublicKey[];
  delegatedPlayers?: number;
  delegatedBases?: number;
  delegationComplete?: boolean;
}): RoomAccount {
  const padded = Array.from({ length: 6 }, (_, i) => opts.players[i] ?? PublicKey.default);
  const occupiedMask = padded.reduce(
    (mask, key, idx) => (key.equals(PublicKey.default) ? mask : mask | (1 << idx)),
    0,
  );
  return {
    id: new BN(opts.id ?? 10),
    state: { settling: {} },
    maxPlayers: 6,
    players: padded,
    startSlot: new BN(100),
    endSlot: new BN(500),
    conveyor: [null, null, null, null, null],
    nextSpawnSlot: new BN(0),
    pendingRoll: null,
    tick: new BN(0),
    creator: opts.players[0] ?? Keypair.generate().publicKey,
    fillWithBots: false,
    msPerSlot: 50,
    validator: Keypair.generate().publicKey,
    delegatedPlayers: opts.delegatedPlayers ?? occupiedMask,
    delegatedBases: opts.delegatedBases ?? occupiedMask,
    delegationComplete: opts.delegationComplete ?? true,
    nextCreatureSeq: 0,
    delegationDeadlineUnixTs: new BN(0),
    lastIncomeSlot: new BN(0),
    incomeRemainders: [0, 0, 0, 0, 0, 0],
    crankScheduled: false,
    vrfRequestPending: false,
    vrfRequestSlot: new BN(0),
  };
}

describe("Settlement batch building and orchestration", () => {
  it("batches a full 6-player room into 6 seat pairs (player before base) plus a room-only batch", () => {
    const [roomAddress] = findRoomPda(10);
    const players = Array.from({ length: 6 }, () => Keypair.generate().publicKey);
    const room = makeRoom({ id: 10, players });

    const batches = buildSettlementBatches(roomAddress, room);
    expect(batches).toHaveLength(7);

    for (let seat = 0; seat < 6; seat++) {
      const batch = batches[seat]!;
      const bit = 1 << seat;
      const [playerPda] = findPlayerPda(roomAddress, players[seat]!);
      const [basePda] = findBasePda(roomAddress, seat);

      expect(batch.kind).toBe("seats");
      expect(batch.playerMask).toBe(bit);
      expect(batch.baseMask).toBe(bit);
      expect(batch.targets).toHaveLength(2);
      expect(batch.targets[0]?.equals(playerPda)).toBe(true);
      expect(batch.targets[1]?.equals(basePda)).toBe(true);
    }

    const roomBatch = batches[6]!;
    expect(roomBatch.kind).toBe("room");
    expect(roomBatch.playerMask).toBe(0);
    expect(roomBatch.baseMask).toBe(0);
    expect(roomBatch.targets).toHaveLength(1);
    expect(roomBatch.targets[0]?.equals(roomAddress)).toBe(true);
  });

  it("filters pending accounts and packs sparse survivors by ascending seat index (player before base)", () => {
    const [roomAddress] = findRoomPda(11);
    const players = Array.from({ length: 4 }, () => Keypair.generate().publicKey);
    const room = makeRoom({ id: 11, players });

    const [p1] = findPlayerPda(roomAddress, players[1]!);
    const [b2] = findBasePda(roomAddress, 2);
    const [p3] = findPlayerPda(roomAddress, players[3]!);

    // Supply pending accounts out of order to verify canonical ordering is enforced.
    const batches = buildSettlementBatches(roomAddress, room, {
      pendingAccounts: [p3, b2, p1],
    });

    // Room is not in pendingAccounts -> no room batch.
    expect(batches).toHaveLength(2);

    // First batch packs seat 1 player + seat 2 base (2 accounts max).
    expect(batches[0]!.playerMask).toBe(1 << 1);
    expect(batches[0]!.baseMask).toBe(1 << 2);
    expect(batches[0]!.targets.map((k) => k.toBase58())).toEqual([p1.toBase58(), b2.toBase58()]);

    // Second batch holds seat 3 player alone.
    expect(batches[1]!.playerMask).toBe(1 << 3);
    expect(batches[1]!.baseMask).toBe(0);
    expect(batches[1]!.targets.map((k) => k.toBase58())).toEqual([p3.toBase58()]);
  });

  it("omits room-only batch when room.delegationComplete is false", () => {
    const [roomAddress] = findRoomPda(12);
    const players = [Keypair.generate().publicKey, Keypair.generate().publicKey];
    const room = makeRoom({ id: 12, players, delegationComplete: false });

    const batches = buildSettlementBatches(roomAddress, room);
    expect(batches).toHaveLength(2);
    expect(batches.every((b) => b.kind === "seats")).toBe(true);
  });

  it("prepends ComputeBudgetProgram limit on settle_round batches and builds read-only finalize_room", () => {
    const [roomAddress] = findRoomPda(13);
    const payer = Keypair.generate().publicKey;
    const players = [payer, Keypair.generate().publicKey];
    const room = makeRoom({ id: 13, players });

    const instructionSets = buildSettleRoundBatchInstructions({
      payer,
      roomAddress,
      room,
    });
    expect(instructionSets).toHaveLength(3);
    for (const set of instructionSets) {
      expect(set.instructions).toHaveLength(2);
      expect(set.instructions[0]?.programId.equals(ComputeBudgetProgram.programId)).toBe(true);
      expect(set.instructions[1]?.programId.equals(SNATCHERS_PROGRAM_ID)).toBe(true);
    }

    const finalizeIx = buildFinalizeRoomInstruction({ roomAddress, room });
    const expectedSeatAccounts = getDelegatedSeatAccounts(roomAddress, room).map((e) => e.pubkey);
    // creator + room + 4 seat accounts
    expect(finalizeIx.keys).toHaveLength(2 + expectedSeatAccounts.length);
    for (let i = 0; i < expectedSeatAccounts.length; i++) {
      const meta = finalizeIx.keys[2 + i]!;
      expect(meta.pubkey.equals(expectedSeatAccounts[i]!)).toBe(true);
      expect(meta.isWritable).toBe(false);
      expect(meta.isSigner).toBe(false);
    }
  });

  it("orchestrates seat batches, room batch, L1 polling, and finalize_room via settleRound", async () => {
    const signerKp = Keypair.generate();
    const signer = createKeypairSigner(signerKp);
    const [roomAddress] = findRoomPda(14);
    const players = [signerKp.publicKey, Keypair.generate().publicKey];
    const room = makeRoom({ id: 14, players });

    const seatKeys = getDelegatedSeatAccounts(roomAddress, room).map((e) => e.pubkey.toBase58());
    const ownerByKey = new Map<string, PublicKey>();
    for (const key of [...seatKeys, roomAddress.toBase58()]) {
      ownerByKey.set(key, DELEGATION_PROGRAM_ID);
    }

    const erSendMock = vi.fn(async () => {
      // Simulate ER returning seat accounts after 2 seat batches, then room after 3rd tx.
      const callIndex = erSendMock.mock.calls.length;
      if (callIndex === 2) {
        for (const k of seatKeys) ownerByKey.set(k, SNATCHERS_PROGRAM_ID);
      } else if (callIndex === 3) {
        ownerByKey.set(roomAddress.toBase58(), SNATCHERS_PROGRAM_ID);
      }
      return `er-sig-${callIndex}`;
    });

    const l1SendMock = vi.fn(async () => "l1-finalize-sig");

    const makeMockConn = (sendRawTransaction: ReturnType<typeof vi.fn>): Connection =>
      ({
        getLatestBlockhash: vi.fn(async () => ({
          blockhash: Keypair.generate().publicKey.toBase58(),
          lastValidBlockHeight: 100,
        })),
        sendRawTransaction,
        confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
        getMultipleAccountsInfo: vi.fn(async (pubkeys: PublicKey[]) =>
          pubkeys.map((pk) => ({
            owner: ownerByKey.get(pk.toBase58()) ?? SNATCHERS_PROGRAM_ID,
            data: Buffer.alloc(0),
            lamports: 1,
            executable: false,
          })),
        ),
      }) as unknown as Connection;

    const l1Conn = makeMockConn(l1SendMock);
    const erConn = makeMockConn(erSendMock);
    const connections = new ConnectionManager({
      l1RpcUrl: "https://l1.test",
      erRpcUrl: "https://er.test",
      createConnection: (endpoint) => (endpoint.includes("l1") ? l1Conn : erConn),
    });

    const result = await settleRound({
      connections,
      signer,
      room: roomAddress,
      roomAccount: room,
      pollIntervalMs: 1,
      retryIntervalMs: 1,
      timeoutMs: 5_000,
    });

    // Signatures come from the signed bytes, not the RPC reply, so a rebroadcast keeps them.
    expect(result.seatSignatures).toHaveLength(2);
    expect(result.roomSignatures).toHaveLength(1);
    const all = [...result.seatSignatures, ...result.roomSignatures, result.finalizeSignature];
    for (const sig of all) expect(sig).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
    expect(new Set(all).size).toBe(4);
    expect(erSendMock).toHaveBeenCalledTimes(3);
    expect(l1SendMock).toHaveBeenCalledTimes(1);
  });
});
