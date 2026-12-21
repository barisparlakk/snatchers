import { EventEmitter } from "node:events";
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
  ConnectionManager,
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
    lastIncomeSlot: new BN(0),
    incomeRemainders: [0, 0, 0, 0, 0, 0],
    crankScheduled: false,
    vrfRequestPending: false,
    vrfRequestSlot: new BN(0),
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
    commitCount: 0,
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

  it("re-reads every account after a reconnect and follows an ER endpoint change", async () => {
    const [roomAddress] = findRoomPda(56);
    const authority = Keypair.generate().publicKey;
    const [playerPda] = findPlayerPda(roomAddress, authority);
    const [basePda] = findBasePda(roomAddress, 0);
    const store = new Map<string, Buffer>();
    const putPlayer = async (x: number) =>
      store.set(
        playerPda.toBase58(),
        await encodePlayerState(makePlayerData(roomAddress, authority, 0, x)),
      );
    store.set(roomAddress.toBase58(), await encodeRoom(makeRoomData(56, [authority])));
    store.set(basePda.toBase58(), await encodeBase(makeBaseData(roomAddress, authority)));
    await putPlayer(100);

    let slot = 10;
    const makeConn = () => {
      const socket = new EventEmitter();
      const listeners = new Map<number, (info: AccountInfo<Buffer>, ctx: Context) => void>();
      let nextId = 1;
      const read = (key: PublicKey) => {
        const data = store.get(key.toBase58());
        return data ? toAccountInfo(data) : null;
      };
      const conn = {
        _rpcWebSocket: socket,
        onAccountChange: vi.fn(
          (_key: PublicKey, cb: (info: AccountInfo<Buffer>, ctx: Context) => void) => {
            listeners.set(nextId, cb);
            return nextId++;
          },
        ),
        removeAccountChangeListener: vi.fn(async (id: number) => void listeners.delete(id)),
        getAccountInfoAndContext: vi.fn(async (key: PublicKey) => ({
          context: { slot },
          value: read(key),
        })),
        getMultipleAccountsInfoAndContext: vi.fn(async (keys: PublicKey[]) => ({
          context: { slot },
          value: keys.map(read),
        })),
      };
      return { conn, socket, listeners };
    };
    const first = makeConn();
    const second = makeConn();
    const connections = new ConnectionManager({
      erEndpoints: [{ rpcUrl: "https://a.test" }, { rpcUrl: "https://b.test" }],
      createConnection: (endpoint) =>
        (endpoint.includes("b.test") ? second.conn : first.conn) as unknown as Connection,
    });

    const snapshots: RoomSnapshot[] = [];
    const states: string[] = [];
    const subscription = subscribeRoom(56, (snapshot) => snapshots.push(snapshot), {
      connections,
      onConnectionState: (state) => states.push(state),
    });
    await vi.waitFor(() => expect(snapshots).toHaveLength(1));
    first.socket.emit("open");
    expect(snapshots).toHaveLength(1);

    // A change made before the first subscriptions were active arrives with a later read.
    await putPlayer(110);
    slot = 11;
    await vi.waitFor(() => expect(snapshots).toHaveLength(2), 2_000);
    expect(snapshots.pop()?.players.get(0)?.state.x).toBe(110);

    first.socket.emit("close");
    await putPlayer(150);
    slot = 20;
    first.socket.emit("open");
    await vi.waitFor(() => expect(snapshots).toHaveLength(2));
    expect(snapshots[1]?.updatedKind).toBe("resync");
    expect(snapshots[1]?.players.get(0)?.state.x).toBe(150);
    expect(states).toEqual(["connected", "disconnected", "connected"]);

    await putPlayer(180);
    slot = 30;
    connections.rotateEr();
    await vi.waitFor(() => expect(snapshots).toHaveLength(3));
    expect(snapshots[2]?.players.get(0)?.state.x).toBe(180);
    expect(first.listeners.size).toBe(0);
    expect(second.listeners.size).toBe(3);

    // One more read follows for changes made before the new subscriptions were active.
    await putPlayer(190);
    slot = 31;
    await vi.waitFor(() => expect(snapshots).toHaveLength(4), 2_000);
    expect(snapshots[3]?.players.get(0)?.state.x).toBe(190);

    // A failed read after a reconnect is retried.
    second.conn.getAccountInfoAndContext.mockRejectedValueOnce(new Error("503"));
    second.socket.emit("close");
    await putPlayer(210);
    slot = 40;
    second.socket.emit("open");
    await vi.waitFor(() => expect(snapshots).toHaveLength(5), 2_000);
    expect(snapshots[4]?.players.get(0)?.state.x).toBe(210);

    await subscription.resync();
    expect(snapshots).toHaveLength(6);
    await subscription();
    expect(second.listeners.size).toBe(0);
    connections.rotateEr();
    await subscription.resync();
    expect(snapshots).toHaveLength(6);
  });
});
