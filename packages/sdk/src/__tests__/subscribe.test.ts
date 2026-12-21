import { BN } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  type AccountInfo,
  type Connection,
  type Context,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  SNATCHERS_PROGRAM_ID,
  encodeBase,
  encodePlayerState,
  encodeRoom,
  findBasePda,
  findPlayerPda,
  findRoomPda,
  subscribeRoom,
  type BaseAccount,
  type PlayerStateAccount,
  type RoomAccount,
  type RoomSnapshot,
} from "../index.js";

function makeRoomData(id: number, players: PublicKey[]): RoomAccount {
  return {
    id: new BN(id),
    state: { running: {} },
    maxPlayers: 6,
    players: Array.from({ length: 6 }, (_, i) => players[i] ?? PublicKey.default),
    startSlot: new BN(10),
    endSlot: new BN(100),
    conveyor: [null, null, null, null, null],
    nextSpawnSlot: new BN(20),
    pendingRoll: null,
    tick: new BN(1),
    creator: players[0]!,
    fillWithBots: false,
    msPerSlot: 50,
    validator: Keypair.generate().publicKey,
    delegatedPlayers: 0b000011,
    delegatedBases: 0b000011,
    delegationComplete: true,
    nextCreatureSeq: 0,
    delegationDeadlineUnixTs: new BN(0),
  };
}

function makePlayerData(
  room: PublicKey,
  authority: PublicKey,
  baseIdx: number,
  x: number,
): PlayerStateAccount {
  return {
    room,
    authority,
    baseIdx,
    x,
    y: 100,
    lastMoveSlot: new BN(12),
    movesInWindow: 1,
    carrying: null,
    cash: new BN(120_000),
    stunnedUntilSlot: new BN(0),
    isBot: false,
    lastMoveSequence: new BN(1),
    moveHistory: Array.from({ length: 12 }, () => ({ slot: new BN(0), distancePx: 0 })),
    depositCrossingCreatureId: null,
  };
}

function makeBaseData(room: PublicKey, owner: PublicKey): BaseAccount {
  return {
    room,
    owner,
    pedestals: [null, null, null, null, null, null],
    insuredUntilSlot: [new BN(0), new BN(0), new BN(0), new BN(0), new BN(0), new BN(0)],
    lockUntilSlot: new BN(0),
    lockReadySlot: new BN(0),
    reservedPedestals: 0,
  };
}

function toAccountInfo(data: Buffer): AccountInfo<Buffer> {
  return {
    data,
    executable: false,
    lamports: 1_000_000,
    owner: SNATCHERS_PROGRAM_ID,
  };
}

describe("subscribeRoom", () => {
  it("hydrates Room + occupied PlayerState + Base, emits live updates, and cleans up on unsubscribe", async () => {
    const [roomAddress] = findRoomPda(55);
    const p0Auth = Keypair.generate().publicKey;
    const p1Auth = Keypair.generate().publicKey;
    const [p0Pda] = findPlayerPda(roomAddress, p0Auth);
    const [b0Pda] = findBasePda(roomAddress, 0);
    const [p1Pda] = findPlayerPda(roomAddress, p1Auth);
    const [b1Pda] = findBasePda(roomAddress, 1);

    const store = new Map<string, Buffer>();
    store.set(roomAddress.toBase58(), await encodeRoom(makeRoomData(55, [p0Auth])));
    store.set(
      p0Pda.toBase58(),
      await encodePlayerState(makePlayerData(roomAddress, p0Auth, 0, 120)),
    );
    store.set(b0Pda.toBase58(), await encodeBase(makeBaseData(roomAddress, p0Auth)));
    store.set(
      p1Pda.toBase58(),
      await encodePlayerState(makePlayerData(roomAddress, p1Auth, 1, 300)),
    );
    store.set(b1Pda.toBase58(), await encodeBase(makeBaseData(roomAddress, p1Auth)));

    let nextSubId = 1;
    const listeners = new Map<
      string,
      { id: number; cb: (info: AccountInfo<Buffer>, ctx: Context) => void }
    >();
    const removedIds: number[] = [];

    const mockConn = {
      onAccountChange: vi.fn(
        (pubkey: PublicKey, cb: (info: AccountInfo<Buffer>, ctx: Context) => void) => {
          const id = nextSubId++;
          listeners.set(pubkey.toBase58(), { id, cb });
          return id;
        },
      ),
      removeAccountChangeListener: vi.fn(async (id: number) => {
        removedIds.push(id);
      }),
      getAccountInfoAndContext: vi.fn(async (pubkey: PublicKey) => {
        const buf = store.get(pubkey.toBase58());
        return {
          context: { slot: 10 },
          value: buf ? toAccountInfo(buf) : null,
        };
      }),
      getMultipleAccountsInfoAndContext: vi.fn(async (pubkeys: PublicKey[]) => ({
        context: { slot: 11 },
        value: pubkeys.map((pk) => {
          const buf = store.get(pk.toBase58());
          return buf ? toAccountInfo(buf) : null;
        }),
      })),
    } as unknown as Connection;

    const snapshots: RoomSnapshot[] = [];
    const unsubscribe = subscribeRoom(55, (snap) => snapshots.push(snap), {
      connection: mockConn,
    });

    // Wait for initial async hydration to flush
    await vi.waitFor(() => expect(snapshots.length).toBe(1));

    expect(snapshots[0]?.updatedKind).toBe("initial");
    expect(snapshots[0]?.roomId).toBe(55n);
    expect(snapshots[0]?.players.get(0)?.state.x).toBe(120);
    expect(snapshots[0]?.bases.has(0)).toBe(true);
    expect(listeners.has(roomAddress.toBase58())).toBe(true);
    expect(listeners.has(p0Pda.toBase58())).toBe(true);
    expect(listeners.has(b0Pda.toBase58())).toBe(true);

    // Emit a live PlayerState update on seat 0
    const movedP0 = await encodePlayerState(makePlayerData(roomAddress, p0Auth, 0, 144));
    listeners.get(p0Pda.toBase58())!.cb(toAccountInfo(movedP0), { slot: 15 });
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]?.updatedKind).toBe("player");
    expect(snapshots[1]?.players.get(0)?.state.x).toBe(144);
    expect(snapshots[1]?.slot).toBe(15);

    // Emit a Room update adding seat 1 -> should automatically subscribe & hydrate seat 1
    const expandedRoom = await encodeRoom(makeRoomData(55, [p0Auth, p1Auth]));
    listeners.get(roomAddress.toBase58())!.cb(toAccountInfo(expandedRoom), { slot: 20 });
    await vi.waitFor(() => expect(snapshots.at(-1)?.players.has(1)).toBe(true));
    expect(listeners.has(p1Pda.toBase58())).toBe(true);
    expect(listeners.has(b1Pda.toBase58())).toBe(true);
    expect(snapshots.at(-1)?.players.get(1)?.state.x).toBe(300);

    await unsubscribe();
    expect(removedIds).toHaveLength(5);
  });
});
