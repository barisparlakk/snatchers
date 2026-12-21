import { BN, Program, type Provider } from "@coral-xyz/anchor";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  SNATCHERS_IDL,
  decodeBase,
  decodeConfig,
  decodePlayerState,
  decodeRoom,
  encodeBase,
  encodeConfig,
  encodePlayerState,
  encodeRoom,
  findBasePda,
  findPlayerPda,
  findRoomPda,
  getCarryKindName,
  getOccupiedSeats,
  getRoomStateName,
  type BaseAccount,
  type ConfigAccount,
  type CreatureRec,
  type PlayerStateAccount,
  type RoomAccount,
  type Snatchers,
} from "../index.js";

function makeProgram(): Program<Snatchers> {
  return new Program<Snatchers>(
    SNATCHERS_IDL as unknown as Snatchers,
    { connection: null as unknown as Connection } as Provider,
  );
}

function sampleCreature(id: number): CreatureRec {
  return {
    id: new BN(id),
    species: 3,
    rarity: 2,
    mutation: 1,
    price: 450,
    incomeMilli: 12_500,
    originalBuyer: Keypair.generate().publicKey,
    stealCount: 2,
  };
}

describe("Account decoders (round-trip with Anchor coder)", () => {
  const program = makeProgram();

  it("round-trips Config account", async () => {
    const original: ConfigAccount = {
      admin: Keypair.generate().publicKey,
      treasury: Keypair.generate().publicKey,
      coreCollection: Keypair.generate().publicKey,
      nextRoomId: new BN(17),
      nextCreatureId: new BN(99),
    };

    const anchorEncoded = await program.coder.accounts.encode("config", original);
    const sdkEncoded = await encodeConfig(original);
    expect(sdkEncoded.equals(anchorEncoded)).toBe(true);

    const decoded = decodeConfig(anchorEncoded);
    expect(decoded.admin.equals(original.admin)).toBe(true);
    expect(decoded.treasury.equals(original.treasury)).toBe(true);
    expect(decoded.coreCollection.equals(original.coreCollection)).toBe(true);
    expect(decoded.nextRoomId.toString()).toBe("17");
    expect(decoded.nextCreatureId.toString()).toBe("99");
  });

  it("round-trips Room account with conveyor, pendingRoll, and enum variants", async () => {
    const p0 = Keypair.generate().publicKey;
    const p2 = Keypair.generate().publicKey;
    const original: RoomAccount = {
      id: new BN(5),
      state: { running: {} },
      maxPlayers: 6,
      players: [p0, PublicKey.default, p2, PublicKey.default, PublicKey.default, PublicKey.default],
      startSlot: new BN(1000),
      endSlot: new BN(7000),
      conveyor: [
        { creature: sampleCreature(101), spawnSlot: new BN(1020), position: 42, fromRight: false },
        null,
        { creature: sampleCreature(102), spawnSlot: new BN(1080), position: 150, fromRight: true },
        null,
        null,
      ],
      nextSpawnSlot: new BN(1140),
      pendingRoll: { species: 9, rarity: 3, mutation: 2 },
      tick: new BN(15),
      creator: p0,
      fillWithBots: true,
      msPerSlot: 50,
      validator: Keypair.generate().publicKey,
      delegatedPlayers: 0b000101,
      delegatedBases: 0b000101,
      delegationComplete: true,
      nextCreatureSeq: 3,
      delegationDeadlineUnixTs: new BN(1_760_000_120),
      lastIncomeSlot: new BN(0),
      incomeRemainders: [0, 0, 0, 0, 0, 0],
      crankScheduled: false,
      vrfRequestPending: false,
      vrfRequestSlot: new BN(990),
    };

    const encoded = await program.coder.accounts.encode("room", original);
    expect((await encodeRoom(original)).equals(encoded)).toBe(true);

    const decoded = decodeRoom(new Uint8Array(encoded));
    expect(decoded.id.toString()).toBe("5");
    expect(getRoomStateName(decoded.state)).toBe("running");
    expect(decoded.maxPlayers).toBe(6);
    expect(decoded.players[0]?.equals(p0)).toBe(true);
    expect(decoded.players[1]?.equals(PublicKey.default)).toBe(true);
    expect(decoded.players[2]?.equals(p2)).toBe(true);
    expect(decoded.conveyor[0]?.creature.id.toString()).toBe("101");
    expect(decoded.conveyor[1]).toBeNull();
    expect(decoded.conveyor[2]?.fromRight).toBe(true);
    expect(decoded.vrfRequestSlot.toString()).toBe("990");
    expect(decoded.pendingRoll).toEqual({ species: 9, rarity: 3, mutation: 2 });
    expect(decoded.delegationComplete).toBe(true);
    expect(decoded.delegationDeadlineUnixTs.toString()).toBe("1760000120");

    const [roomAddress] = findRoomPda(5);
    const occupied = getOccupiedSeats(roomAddress, decoded);
    expect(occupied.map((s) => s.seatIndex)).toEqual([0, 2]);
    expect(occupied[0]?.playerAddress.equals(findPlayerPda(roomAddress, p0)[0])).toBe(true);
    expect(occupied[1]?.baseAddress.equals(findBasePda(roomAddress, 2)[0])).toBe(true);
  });

  it("round-trips PlayerState account with carried creature and move history", async () => {
    const creature = sampleCreature(777);
    const moveHistory = Array.from({ length: 12 }, (_, idx) => ({
      slot: new BN(2000 + idx),
      distancePx: idx * 2,
    }));

    const original: PlayerStateAccount = {
      room: Keypair.generate().publicKey,
      authority: Keypair.generate().publicKey,
      baseIdx: 4,
      x: 512,
      y: 384,
      lastMoveSlot: new BN(2011),
      movesInWindow: 5,
      carrying: {
        creature,
        fromBase: 1,
        fromPedestal: 2,
        kind: { stolen: {} },
      },
      cash: new BN(250_000),
      stunnedUntilSlot: new BN(2050),
      isBot: true,
      lastMoveSequence: new BN(42),
      moveHistory,
      depositCrossingCreatureId: new BN(777),
    };

    const encoded = await program.coder.accounts.encode("playerState", original);
    expect((await encodePlayerState(original)).equals(encoded)).toBe(true);

    const decoded = decodePlayerState(encoded);
    expect(decoded.room.equals(original.room)).toBe(true);
    expect(decoded.authority.equals(original.authority)).toBe(true);
    expect(decoded.baseIdx).toBe(4);
    expect(decoded.x).toBe(512);
    expect(decoded.y).toBe(384);
    expect(decoded.carrying).not.toBeNull();
    expect(getCarryKindName(decoded.carrying!.kind)).toBe("stolen");
    expect(decoded.carrying!.creature.id.toString()).toBe("777");
    expect(decoded.cash.toString()).toBe("250000");
    expect(decoded.lastMoveSequence.toString()).toBe("42");
    expect(decoded.moveHistory).toHaveLength(12);
    expect(decoded.moveHistory[11]?.distancePx).toBe(22);
    expect(decoded.depositCrossingCreatureId?.toString()).toBe("777");
  });

  it("round-trips Base account with pedestals and insurance", async () => {
    const creature = sampleCreature(55);
    const original: BaseAccount = {
      room: Keypair.generate().publicKey,
      owner: Keypair.generate().publicKey,
      pedestals: [creature, null, null, sampleCreature(56), null, null],
      insuredUntilSlot: [new BN(3000), new BN(0), new BN(0), new BN(3500), new BN(0), new BN(0)],
      lockUntilSlot: new BN(2800),
      lockReadySlot: new BN(3200),
      reservedPedestals: 0b000010,
      commitCount: 3,
    };

    const encoded = await program.coder.accounts.encode("base", original);
    expect((await encodeBase(original)).equals(encoded)).toBe(true);

    const decoded = decodeBase(encoded);
    expect(decoded.room.equals(original.room)).toBe(true);
    expect(decoded.owner.equals(original.owner)).toBe(true);
    expect(decoded.pedestals[0]?.id.toString()).toBe("55");
    expect(decoded.pedestals[1]).toBeNull();
    expect(decoded.pedestals[3]?.id.toString()).toBe("56");
    expect(decoded.insuredUntilSlot[3]?.toString()).toBe("3500");
    expect(decoded.lockUntilSlot.toString()).toBe("2800");
    expect(decoded.lockReadySlot.toString()).toBe("3200");
    expect(decoded.reservedPedestals).toBe(0b000010);
    expect(decoded.commitCount).toBe(3);
  });
});
