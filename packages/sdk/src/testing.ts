import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { ARENA_CONTRACT } from "shared";
import type {
  BaseAccount,
  BeltItem,
  Carried,
  CreatureRec,
  PlayerStateAccount,
  RoomAccount,
} from "./accounts.js";
import type { RoomSnapshot } from "./subscribe.js";

/**
 * Snapshot builders for tests of code that reads rounds. Import them from `sdk/testing`.
 */
const key = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte));

export function testCreature(id: number, overrides: Partial<CreatureRec> = {}): CreatureRec {
  return {
    id: new BN(id),
    species: 0,
    rarity: 0,
    mutation: 0,
    price: 40,
    incomeMilli: 1_000,
    originalOwner: PublicKey.default,
    stealCount: 0,
    ...overrides,
  };
}

export function testBeltItem(
  creature: CreatureRec,
  overrides: Partial<Omit<BeltItem, "creature">> = {},
): BeltItem {
  return { creature, position: 0, spawnSlot: new BN(1_000), fromRight: false, ...overrides };
}

export function testCarried(
  creature: CreatureRec,
  kind: "bought" | "stolen",
  fromBase = 0,
  fromPedestal = 0,
): Carried {
  return { creature, kind: { [kind]: {} }, fromBase, fromPedestal } as unknown as Carried;
}

/** A running round where every seat stands on its spawn point and owns nothing. */
export function testSnapshot(
  options: {
    seats?: number;
    players?: Record<number, Partial<PlayerStateAccount>>;
    bases?: Record<number, Partial<BaseAccount>>;
    room?: Partial<RoomAccount>;
    slot?: number;
  } = {},
): RoomSnapshot {
  const { seats = 2, slot = 1_000 } = options;
  const seatIndexes = Array.from({ length: seats }, (_, seat) => seat);
  const room = key(99);
  return {
    roomId: 7n,
    roomAddress: room,
    room: {
      id: new BN(7),
      state: { running: {} },
      maxPlayers: seats,
      players: Array.from({ length: 6 }, (_, seat) =>
        seat < seats ? key(seat + 1) : PublicKey.default,
      ),
      startSlot: new BN(0),
      endSlot: new BN(30_000),
      conveyor: [null, null, null, null, null],
      nextSpawnSlot: new BN(0),
      pendingRoll: null,
      tick: new BN(1),
      creator: key(1),
      fillWithBots: false,
      msPerSlot: 10,
      validator: PublicKey.default,
      delegatedPlayers: 0,
      delegatedBases: 0,
      delegationComplete: false,
      nextCreatureSeq: 0,
      delegationDeadlineUnixTs: new BN(0),
      lastIncomeSlot: new BN(0),
      incomeRemainders: [0, 0, 0, 0, 0, 0],
      crankScheduled: false,
      vrfRequestPending: false,
      vrfRequestSlot: new BN(0),
      ...options.room,
    },
    players: new Map(
      seatIndexes.map((seat) => [
        seat,
        {
          seatIndex: seat,
          address: key(seat + 11),
          authority: key(seat + 1),
          state: {
            room,
            authority: key(seat + 1),
            baseIdx: seat,
            ...ARENA_CONTRACT.bases[seat]!.spawn,
            carrying: null,
            lastMoveSlot: new BN(0),
            movesInWindow: 0,
            cash: new BN(120_000),
            stunnedUntilSlot: new BN(0),
            isBot: false,
            lastMoveSequence: new BN(0),
            moveHistory: Array.from({ length: 12 }, () => ({ slot: new BN(0), distancePx: 0 })),
            depositCrossingCreatureId: null,
            ...options.players?.[seat],
          },
        },
      ]),
    ),
    bases: new Map(
      seatIndexes.map((seat) => [
        seat,
        {
          seatIndex: seat,
          address: key(seat + 21),
          state: {
            room,
            owner: key(seat + 1),
            pedestals: [null, null, null, null, null, null],
            insuredUntilSlot: Array.from({ length: 6 }, () => new BN(0)),
            lockUntilSlot: new BN(0),
            lockReadySlot: new BN(0),
            reservedPedestals: 0,
            commitCount: 0,
            ...options.bases?.[seat],
          },
        },
      ]),
    ),
    slot,
    updatedKind: "initial",
    updatedAddress: room,
    timestampMs: 0,
  };
}
