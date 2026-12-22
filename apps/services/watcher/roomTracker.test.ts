import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  ConnectionManager,
  DELEGATION_PROGRAM_ID,
  SNATCHERS_IDL,
  SNATCHERS_PROGRAM_ID,
  encodeBase,
  encodeConfig,
  encodePlayerState,
  encodeRoom,
  findBasePda,
  findConfigPda,
  findCreatureAssetPda,
  findPlayerPda,
  findRoomPda,
  getSnatchersCoder,
  type BaseAccount,
  type ConfigAccount,
  type PlayerStateAccount,
  type RoomAccount,
} from "sdk";
import { testCarried, testCreature, testSnapshot } from "sdk/testing";
import { toSdkPublicKey, type SdkPublicKey } from "./config.js";
import { tagInstructionData } from "./events.js";
import { createHealthServer, WatcherMetrics } from "./health.js";
import { joinRoomInstructionData } from "./joins.js";
import { createJsonLogger, type Logger } from "./logger.js";
import type { DbRoomStatus, PlayerResultWriteInput, RoomWriteInput } from "./results.js";
import { RoomTracker } from "./roomTracker.js";
import {
  ROOM_STATUS_ORDER,
  type StoredRoomRecord,
  type UpsertRoomResult,
  type WatcherStore,
} from "./store.js";

type SdkBN = ReturnType<typeof testCreature>["id"];
const BN = testCreature(0).id.constructor as new (value: number | string) => SdkBN;

function key(byte: number): SdkPublicKey {
  return toSdkPublicKey(new Uint8Array(32).fill(byte));
}

function encodeEventLog(eventName: "creatureStolen" | "creatureCashedOut", data: unknown): string {
  const idlEvents = (
    SNATCHERS_IDL as { events?: Array<{ name: string; discriminator: number[] }> }
  ).events!;
  const def = idlEvents.find((e) => e.name.toLowerCase() === eventName.toLowerCase())!;
  const body = getSnatchersCoder().types.encode(eventName, data);
  return `Program data: ${Buffer.concat([Buffer.from(def.discriminator), body]).toString("base64")}`;
}

function wrapProgramLogs(inner: string[], programId: SdkPublicKey = SNATCHERS_PROGRAM_ID): string[] {
  const id = programId.toBase58();
  return [`Program ${id} invoke [1]`, ...inner, `Program ${id} success`];
}

function buildCoreAssetBytes(attrs: Record<string, string>): Buffer {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushU8 = (v: number) => chunks.push(Uint8Array.of(v));
  const pushU32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    chunks.push(b);
  };
  const pushU64 = (v: bigint) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, true);
    chunks.push(b);
  };
  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    pushU32(bytes.length);
    chunks.push(bytes);
  };

  pushU8(1); // AssetV1
  chunks.push(new Uint8Array(32).fill(1));
  pushU8(2); // Collection
  chunks.push(new Uint8Array(32).fill(2));
  pushStr("Creature #1");
  pushStr("https://snatchers.example/nft/creatures/1.json");
  pushU8(0); // seq None
  pushU8(3); // PluginHeaderV1
  pushU64(0n);
  pushU8(6); // Attributes
  const entries = Object.entries(attrs);
  pushU32(entries.length);
  for (const [k, v] of entries) {
    pushStr(k);
    pushStr(v);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

interface StoredAccount {
  data: Buffer;
  owner: SdkPublicKey;
  slot: number;
}

interface StoredTx {
  signature: string;
  slot: number;
  err: unknown;
  logs: string[];
  addresses: Set<string>;
  version: "legacy" | 0 | 1;
  message: FakeMessage;
}

interface FakeMessage {
  accountKeys: string[];
  instructions: Array<{ programIdIndex: number; accounts: number[]; data: string }>;
}

/**
 * In-memory fake Solana RPC + WebSocket connection matching the `@solana/web3.js` v1.98
 * surface used by `sdk` (`fetchRoomSnapshot`, `fetchConfig`) and `RoomTracker`.
 */
class FakeSolanaConnection {
  readonly _rpcWebSocket = new EventEmitter();
  slot = 100;

  constructor() {
    // Every followed room listens to the shared socket.
    this._rpcWebSocket.setMaxListeners(0);
  }

  private readonly accounts = new Map<string, StoredAccount>();
  private readonly txs: StoredTx[] = [];
  private nextListenerId = 1;
  private readonly accountListeners = new Map<
    number,
    { address: string; cb: (info: { data: Buffer; executable: boolean; lamports: number; owner: SdkPublicKey }, ctx: { slot: number }) => void }
  >();
  private readonly programListeners = new Map<
    number,
    {
      programId: string;
      cb: (
        keyed: {
          accountId: SdkPublicKey;
          accountInfo: { data: Buffer; executable: boolean; lamports: number; owner: SdkPublicKey };
        },
        ctx: { slot: number },
      ) => void;
    }
  >();
  private readonly logListeners = new Map<
    number,
    {
      address: string;
      cb: (logs: { signature: string; err: unknown; logs: string[] }, ctx: { slot: number }) => void;
    }
  >();

  setAccount(
    address: SdkPublicKey,
    data: Buffer,
    options: { owner?: SdkPublicKey; slot?: number; notify?: boolean } = {},
  ): void {
    const owner = options.owner ?? SNATCHERS_PROGRAM_ID;
    const slot = options.slot ?? ++this.slot;
    this.slot = Math.max(this.slot, slot);
    const addrStr = address.toBase58();
    this.accounts.set(addrStr, { data, owner, slot });

    if (options.notify !== false) {
      const info = { data, executable: false, lamports: 1_000_000, owner };
      for (const listener of [...this.accountListeners.values()]) {
        if (listener.address === addrStr) {
          listener.cb(info, { slot });
        }
      }
      for (const listener of [...this.programListeners.values()]) {
        if (listener.programId === owner.toBase58() && data.length >= 8 && data[0] === 156) {
          listener.cb({ accountId: address, accountInfo: info }, { slot });
        }
      }
    }
  }

  deleteAccount(address: SdkPublicKey): void {
    this.accounts.delete(address.toBase58());
  }

  addTransaction(
    signature: string,
    addresses: readonly SdkPublicKey[],
    logs: string[],
    options: {
      err?: unknown;
      emitLogs?: boolean;
      version?: StoredTx["version"];
      message?: FakeMessage;
    } = {},
  ): void {
    const slot = ++this.slot;
    const addrSet = new Set(addresses.map((a) => a.toBase58()));
    this.txs.unshift({
      signature,
      slot,
      err: options.err ?? null,
      logs,
      addresses: addrSet,
      version: options.version ?? "legacy",
      message: options.message ?? { accountKeys: [key(200).toBase58()], instructions: [] },
    });
    if (options.emitLogs !== false) {
      for (const listener of [...this.logListeners.values()]) {
        if (addrSet.has(listener.address)) {
          listener.cb({ signature, err: options.err ?? null, logs }, { slot });
        }
      }
    }
  }

  emitWsClose(): void {
    this._rpcWebSocket.emit("close");
  }

  emitWsOpen(): void {
    this._rpcWebSocket.emit("open");
  }

  async getAccountInfo(address: SdkPublicKey) {
    const entry = this.accounts.get(address.toBase58());
    if (!entry) return null;
    return { data: entry.data, executable: false, lamports: 1_000_000, owner: entry.owner };
  }

  async getAccountInfoAndContext(address: SdkPublicKey) {
    const entry = this.accounts.get(address.toBase58());
    return {
      context: { slot: entry?.slot ?? this.slot },
      value: entry
        ? { data: entry.data, executable: false, lamports: 1_000_000, owner: entry.owner }
        : null,
    };
  }

  async getMultipleAccountsInfo(addresses: SdkPublicKey[]) {
    return addresses.map((addr) => {
      const entry = this.accounts.get(addr.toBase58());
      return entry
        ? { data: entry.data, executable: false, lamports: 1_000_000, owner: entry.owner }
        : null;
    });
  }

  async getMultipleAccountsInfoAndContext(addresses: SdkPublicKey[]) {
    const value = await this.getMultipleAccountsInfo(addresses);
    return { context: { slot: this.slot }, value };
  }

  async getProgramAccounts(
    programId: SdkPublicKey,
    config?: { filters?: Array<{ memcmp?: { offset: number; bytes: string } }> },
  ) {
    const pid = programId.toBase58();
    const out: Array<{
      pubkey: SdkPublicKey;
      account: { data: Buffer; executable: boolean; lamports: number; owner: SdkPublicKey };
    }> = [];
    for (const [addrStr, entry] of this.accounts.entries()) {
      if (entry.owner.toBase58() !== pid) continue;
      if (config?.filters && config.filters.length > 0) {
        // Basic discriminator length guard; room accounts are distinguished by Anchor discriminator.
        const decoded = entry.data.length >= 8;
        if (!decoded) continue;
        // Skip Config accounts when Room discriminator filter is applied (Config disc starts with 155, Room with 156).
        if (entry.data[0] !== 156) continue;
      }
      out.push({
        pubkey: toSdkPublicKey(addrStr),
        account: { data: entry.data, executable: false, lamports: 1_000_000, owner: entry.owner },
      });
    }
    return out;
  }

  onAccountChange(
    address: SdkPublicKey,
    cb: (info: { data: Buffer; executable: boolean; lamports: number; owner: SdkPublicKey }, ctx: { slot: number }) => void,
  ): number {
    const id = this.nextListenerId++;
    this.accountListeners.set(id, { address: address.toBase58(), cb });
    return id;
  }

  async removeAccountChangeListener(id: number): Promise<void> {
    this.accountListeners.delete(id);
  }

  onProgramAccountChange(
    programId: SdkPublicKey,
    cb: (
      keyed: {
        accountId: SdkPublicKey;
        accountInfo: { data: Buffer; executable: boolean; lamports: number; owner: SdkPublicKey };
      },
      ctx: { slot: number },
    ) => void,
  ): number {
    const id = this.nextListenerId++;
    this.programListeners.set(id, { programId: programId.toBase58(), cb });
    return id;
  }

  async removeProgramAccountChangeListener(id: number): Promise<void> {
    this.programListeners.delete(id);
  }

  onLogs(
    address: SdkPublicKey,
    cb: (logs: { signature: string; err: unknown; logs: string[] }, ctx: { slot: number }) => void,
  ): number {
    const id = this.nextListenerId++;
    this.logListeners.set(id, { address: address.toBase58(), cb });
    return id;
  }

  async removeOnLogsListener(id: number): Promise<void> {
    this.logListeners.delete(id);
  }

  async getSignaturesForAddress(address: SdkPublicKey, options?: { limit?: number; before?: string }) {
    const addrStr = address.toBase58();
    const limit = options?.limit ?? 100;
    const matching = this.txs.filter((tx) => tx.addresses.has(addrStr));
    const start = matching.findIndex((tx) => tx.signature === options?.before) + 1;
    return matching
      .slice(start, start + limit)
      .map((tx) => ({
        signature: tx.signature,
        slot: tx.slot,
        err: tx.err,
        memo: null,
        blockTime: null,
      }));
  }

  async getTransaction(signature: string) {
    const tx = this.txs.find((t) => t.signature === signature);
    if (!tx) return null;
    return {
      slot: tx.slot,
      version: tx.version,
      transaction: { message: tx.message },
      meta: {
        err: tx.err,
        logMessages: tx.logs,
      },
    };
  }

  /** Raw account reads, as the poller does them on the ER. */
  async readAccounts(keys: readonly string[]) {
    return keys.map((address) => {
      const entry = this.accounts.get(address);
      return entry ? { data: [entry.data.toString("base64"), "base64"] } : null;
    });
  }

  /** Refuses transactions above the requested version, like a real node. */
  async _rpcRequest(
    method: string,
    args: [string | string[], { maxSupportedTransactionVersion?: number }],
  ) {
    if (method === "getMultipleAccounts") {
      const value = await this.readAccounts(args[0] as string[]);
      return { result: { context: { slot: this.slot }, value } };
    }
    if (method !== "getTransaction") throw new Error(`Unexpected RPC method ${method}`);
    const tx = await this.getTransaction(args[0] as string);
    const highest = args[1].maxSupportedTransactionVersion ?? 0;
    if (tx && tx.version !== "legacy" && tx.version > highest) {
      const message = `Transaction version (${tx.version}) is not supported by the requesting client`;
      return { error: { code: -32015, message } };
    }
    return { result: tx };
  }

  hasTransaction(signature: string): boolean {
    return this.txs.some((tx) => tx.signature === signature);
  }

  get activeListenerCount(): number {
    return this.accountListeners.size + this.programListeners.size + this.logListeners.size;
  }
}

class InMemoryWatcherStore implements WatcherStore {
  readonly rooms = new Map<string, StoredRoomRecord>();
  readonly results = new Map<string, PlayerResultWriteInput>();
  readonly operations: string[] = [];
  down = false;

  async loadRoomsIndex(): Promise<StoredRoomRecord[]> {
    if (this.down) throw new Error("DB down");
    return [...this.rooms.values()];
  }

  async getRoom(roomId: bigint): Promise<StoredRoomRecord | null> {
    if (this.down) throw new Error("DB down");
    return this.rooms.get(roomId.toString(10)) ?? null;
  }

  async upsertRoom(room: RoomWriteInput): Promise<UpsertRoomResult> {
    if (this.down) throw new Error("DB down");
    const idStr = room.id.toString(10);
    const existing = this.rooms.get(idStr);
    if (existing) {
      if (existing.status === "settled") {
        return { applied: false, status: "settled", reason: "already_settled" };
      }
      if (ROOM_STATUS_ORDER[room.status] < ROOM_STATUS_ORDER[existing.status]) {
        return { applied: false, status: existing.status, reason: "status_regression" };
      }
    }
    const mergedSigs = [...new Set([...(existing?.commitSignatures ?? []), ...room.commitSignatures])];
    this.rooms.set(idStr, {
      id: room.id,
      roomPda: room.roomPda,
      status: room.status,
      maxPlayers: room.maxPlayers,
      humans: room.humans,
      bots: room.bots,
      startedAt: existing?.startedAt ?? room.startedAt,
      endedAt: existing?.endedAt ?? room.endedAt,
      winner: room.winner ?? existing?.winner ?? null,
      startSlot: existing?.startSlot ?? room.startSlot,
      endSlot: room.endSlot ?? existing?.endSlot ?? null,
      commitSignatures: mergedSigs,
    });
    this.operations.push(`rooms:${idStr}:${room.status}`);
    return { applied: true, status: room.status };
  }

  async saveRoomWithResults(
    room: RoomWriteInput,
    results: readonly PlayerResultWriteInput[],
  ): Promise<UpsertRoomResult> {
    if (this.down) throw new Error("DB down");
    const preStatus: DbRoomStatus =
      room.status === "settled" && results.length > 0 ? "ended" : room.status;
    const pre = await this.upsertRoom({ ...room, status: preStatus });
    if (!pre.applied && (pre.reason === "already_settled" || pre.reason === "status_regression")) {
      return pre;
    }
    for (const row of results) {
      if (!this.rooms.has(row.roomId.toString(10))) {
        throw new Error("FK violation: room does not exist");
      }
      this.results.set(`${row.roomId.toString(10)}:${row.playerPubkey}`, row);
      this.operations.push(`results:${row.roomId.toString(10)}:${row.playerPubkey}`);
    }
    if (room.status === "settled" && results.length > 0) {
      return this.upsertRoom(room);
    }
    return pre;
  }

  resultsForRoom(roomId: bigint): PlayerResultWriteInput[] {
    const prefix = `${roomId.toString(10)}:`;
    return [...this.results.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v)
      .sort((a, b) => a.rank - b.rank);
  }
}

function makeHarness() {
  const l1 = new FakeSolanaConnection();
  const er = new FakeSolanaConnection();
  const connections = new ConnectionManager({
    l1RpcUrl: "http://l1.test",
    erRpcUrl: "http://er.test",
    erWsUrl: "ws://er.test",
    createConnection: (endpoint) =>
      (endpoint.includes("l1") ? l1 : er) as unknown as ConnectionManager["l1"],
  });
  const store = new InMemoryWatcherStore();
  const metrics = new WatcherMetrics({ maxLagMs: 60_000 });
  const logger = createJsonLogger();
  return { l1, er, connections, store, metrics, logger };
}

function makeRoomAccounts(
  roomId: bigint,
  state: RoomAccount["state"],
  options: {
    seats?: number;
    delegationComplete?: boolean;
    startSlot?: number;
    endSlot?: number;
    players?: Record<number, Partial<PlayerStateAccount>>;
    bases?: Record<number, Partial<BaseAccount>>;
  } = {},
) {
  const seats = options.seats ?? 4;
  const [roomAddress] = findRoomPda(roomId);
  const authorities = Array.from({ length: seats }, (_, i) => key(i + 1));
  const baseSnap = testSnapshot({
    seats,
    room: {
      id: new BN(roomId.toString(10)),
      state,
      maxPlayers: seats,
      players: Array.from({ length: 6 }, (_, i) => authorities[i] ?? toSdkPublicKey(new Uint8Array(32))),
      creator: authorities[0]!,
      startSlot: new BN(options.startSlot ?? 0),
      endSlot: new BN(options.endSlot ?? 0),
      delegationComplete: options.delegationComplete ?? false,
      delegatedPlayers: (1 << seats) - 1,
      delegatedBases: (1 << seats) - 1,
    },
    players: Object.fromEntries(
      authorities.map((auth, seat) => [
        seat,
        {
          room: roomAddress,
          authority: auth,
          baseIdx: seat,
          isBot: seat > 0,
          cash: new BN(120_000),
          ...options.players?.[seat],
        },
      ]),
    ),
    bases: Object.fromEntries(
      authorities.map((auth, seat) => [
        seat,
        {
          room: roomAddress,
          owner: auth,
          ...options.bases?.[seat],
        },
      ]),
    ),
  });

  const playerPdas = authorities.map((auth) => findPlayerPda(roomAddress, auth)[0]);
  const basePdas = authorities.map((_, seat) => findBasePda(roomAddress, seat)[0]);
  return {
    roomAddress,
    authorities,
    playerPdas,
    basePdas,
    room: baseSnap.room!,
    players: authorities.map((_, seat) => baseSnap.players.get(seat)!.state),
    bases: authorities.map((_, seat) => baseSnap.bases.get(seat)!.state),
  };
}

/** The seat's `join_room` transaction. `payer` defaults to the player, like for a real person. */
function addJoin(
  conn: FakeSolanaConnection,
  bundle: ReturnType<typeof makeRoomAccounts>,
  seat: number,
  options: { payer?: SdkPublicKey; room?: SdkPublicKey; version?: StoredTx["version"] } = {},
): string {
  const authority = bundle.authorities[seat]!;
  const player = bundle.playerPdas[seat]!;
  const signature = `join-${bundle.roomAddress.toBase58()}-${seat}`;
  const accountKeys = [
    options.payer ?? authority,
    authority,
    options.room ?? bundle.roomAddress,
    player,
    bundle.basePdas[seat]!,
    SNATCHERS_PROGRAM_ID,
  ].map((address) => address.toBase58());
  if (!conn.hasTransaction(signature)) {
    // Listed under the player only. Room history tests add the room transactions they need.
    conn.addTransaction(signature, [player], [], {
      emitLogs: false,
      version: options.version,
      message: {
        accountKeys,
        instructions: [
          { programIdIndex: 5, accounts: [1, 2, 3, 4], data: joinRoomInstructionData(seat) },
        ],
      },
    });
  }
  return signature;
}

async function seedAccounts(
  conn: FakeSolanaConnection,
  bundle: ReturnType<typeof makeRoomAccounts>,
  options: { owner?: SdkPublicKey; notify?: boolean; slot?: number } = {},
) {
  for (let i = 0; i < bundle.authorities.length; i++) {
    conn.setAccount(bundle.playerPdas[i]!, await encodePlayerState(bundle.players[i]!), options);
    conn.setAccount(bundle.basePdas[i]!, await encodeBase(bundle.bases[i]!), options);
    addJoin(conn, bundle, i);
  }
  conn.setAccount(bundle.roomAddress, await encodeRoom(bundle.room), options);
}

async function setConfig(l1: FakeSolanaConnection, nextRoomId: bigint) {
  const [configPda] = findConfigPda();
  const cfg: ConfigAccount = {
    admin: key(50),
    treasury: key(51),
    coreCollection: key(52),
    nextRoomId: new BN(nextRoomId.toString(10)),
    nextCreatureId: new BN(0),
  };
  l1.setAccount(configPda, await encodeConfig(cfg), { notify: false });
}

async function flushMicrotasks(ticks = 12): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
  await new Promise((r) => setTimeout(r, 15));
}

function makeCapturingLogger() {
  const entries: Array<Record<string, unknown>> = [];
  const push = (entry: unknown) => void entries.push(entry as Record<string, unknown>);
  const logger = { info: push, warn: push, error: push } as unknown as Logger;
  return { logger, named: (event: string) => entries.filter((entry) => entry.event === event) };
}

const RPC_429 = () => new Error("429 Too Many Requests");

/** Harness with a clock the test moves by hand, and a log it can inspect. */
function makeControlledHarness() {
  const base = makeHarness();
  const { logger, named } = makeCapturingLogger();
  const clock = { ms: 1_700_000_000_000 };
  const createTracker = () =>
    new RoomTracker({
      connections: base.connections,
      store: base.store,
      metrics: base.metrics,
      logger,
      now: () => clock.ms,
      enableTimers: false,
    });
  return { ...base, logger, named, clock, createTracker };
}

function storedRoom(roomId: bigint, status: DbRoomStatus): StoredRoomRecord {
  return {
    id: roomId,
    roomPda: findRoomPda(roomId)[0].toBase58(),
    status,
    maxPlayers: 2,
    humans: 1,
    bots: 1,
    startedAt: null,
    endedAt: null,
    winner: null,
    startSlot: null,
    endSlot: null,
    commitSignatures: [],
  };
}

function cashOutLogs(
  bundle: ReturnType<typeof makeRoomAccounts>,
  creatureId: number,
  seat: number,
): string[] {
  return wrapProgramLogs([
    encodeEventLog("creatureCashedOut", {
      room: bundle.roomAddress,
      creatureId: new BN(creatureId),
      owner: bundle.authorities[seat]!,
      recipient: bundle.authorities[seat]!,
      asset: findCreatureAssetPda(BigInt(creatureId))[0],
    }),
  ]);
}

describe("RoomTracker end-to-end (no network)", () => {
  it("tracks full room lifecycle lobby -> running -> settling (ended) -> L1 finalized (settled) with steals, proven tags, and L1 commit receipts", async () => {
    const { l1, er, connections, store, metrics, logger } = makeHarness();
    const roomId = 1n;
    await setConfig(l1, 2n);

    // 1. Lobby created on L1 (1 human, 3 bots)
    const lobby = makeRoomAccounts(roomId, { lobby: {} }, { seats: 4 });
    await seedAccounts(l1, lobby, { notify: false });

    const tracker = new RoomTracker({
      connections,
      store,
      metrics,
      logger,
      enableTimers: false,
    });
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();

    expect(store.rooms.get("1")?.status).toBe("lobby");
    expect(store.rooms.get("1")?.humans).toBe(1);
    expect(store.rooms.get("1")?.bots).toBe(3);

    // 2. Room delegated to ER and started (`Running`)
    const stolenCreature = testCreature(500, { species: 6, rarity: 2, mutation: 0 }); // Couchbear Epic None = 420_000
    const taggedCreature = testCreature(501, { species: 1, rarity: 1, mutation: 0 }); // Toastrat Rare None = 42_000

    const runningEr = makeRoomAccounts(
      roomId,
      { running: {} },
      {
        seats: 4,
        delegationComplete: true,
        startSlot: 1_000,
        endSlot: 7_000,
        players: {
          0: { cash: new BN(200_000) },
          1: {
            cash: new BN(150_000),
            carrying: testCarried(taggedCreature, "stolen", 0, 1),
            stunnedUntilSlot: new BN(0),
          },
        },
        bases: {
          0: { pedestals: [stolenCreature, null, null, null, null, null], reservedPedestals: 1 << 1 },
        },
      },
    );
    await seedAccounts(er, runningEr, { notify: false, slot: 1_000 });
    // On L1, ownership flips to DELEGATION_PROGRAM_ID during delegation.
    await seedAccounts(l1, { ...lobby, room: { ...lobby.room, delegationComplete: true } }, {
      owner: DELEGATION_PROGRAM_ID,
      notify: false,
    });

    await tracker.runDiscoveryCycle();
    await flushMicrotasks();

    expect(store.rooms.get("1")?.status).toBe("running");
    expect(tracker.getTrackedRoomIds()).toEqual([1n]);

    // 3. Emit a proven tag: seat 1 was carrying stolen creature from seat 0, now carrying=null and stunnedUntilSlot increased.
    const taggedSeat1: PlayerStateAccount = {
      ...runningEr.players[1]!,
      carrying: null,
      stunnedUntilSlot: new BN(1_050),
    };
    er.setAccount(runningEr.playerPdas[1]!, await encodePlayerState(taggedSeat1), { slot: 1_020 });
    await tracker.pollLiveRooms();

    // 4. Seat 2 steals creature #500 from seat 0. The bell snapshot shows it, and because nobody
    // looked since slot 1_020, the transactions are read too. Both must count as one steal.
    const stealSig = "5StealErSig11111111111111111111111111111111111111111111111111111";
    const stealLogs = wrapProgramLogs([
      encodeEventLog("creatureStolen", {
        room: runningEr.roomAddress,
        creatureId: new BN(500),
        fromBase: 0,
        toBase: 2,
        thief: runningEr.authorities[2]!,
        victim: runningEr.authorities[0]!,
        stealCount: 1,
        committed: true,
      }),
    ]);
    er.addTransaction(stealSig, [runningEr.roomAddress, runningEr.basePdas[0]!], stealLogs);

    // 5. Bell rings on ER -> RoomState::Settling (creature #500 now on seat 2's pedestal, #501 back on seat 0).
    const settlingEr = makeRoomAccounts(
      roomId,
      { settling: {} },
      {
        seats: 4,
        delegationComplete: true,
        startSlot: 1_000,
        endSlot: 7_000,
        players: {
          0: { cash: new BN(200_000) },
          1: { cash: new BN(150_000), stunnedUntilSlot: new BN(1_050) },
          2: { cash: new BN(180_000) },
          3: { cash: new BN(120_000) },
        },
        bases: {
          0: { pedestals: [null, taggedCreature, null, null, null, null] },
          2: {
            pedestals: [{ ...stolenCreature, stealCount: 1 }, null, null, null, null, null],
          },
        },
      },
    );
    await seedAccounts(er, settlingEr, { slot: 7_000 });
    await tracker.pollLiveRooms();

    expect(store.rooms.get("1")?.status).toBe("ended");
    const endedResults = store.resultsForRoom(1n);
    expect(endedResults).toHaveLength(4);

    // 6. L1 finalization lands (`RoomState::Ended`), and seat 2 IMMEDIATELY cashes out creature #500 on L1!
    // Pre-cash-out ER state MUST be preferred so seat 2 keeps full net worth (180_000 + 420_000 = 600_000).
    const [asset500] = findCreatureAssetPda(500n);
    const finalizedL1 = makeRoomAccounts(
      roomId,
      { ended: {} },
      {
        seats: 4,
        delegationComplete: false,
        startSlot: 1_000,
        endSlot: 7_000,
        players: {
          0: { cash: new BN(200_000) },
          1: { cash: new BN(150_000), stunnedUntilSlot: new BN(1_050) },
          2: { cash: new BN(180_000) },
          3: { cash: new BN(120_000) },
        },
        bases: {
          0: { pedestals: [null, taggedCreature, null, null, null, null] },
          2: { pedestals: [null, null, null, null, null, null] }, // emptied by cash_out!
        },
      },
    );
    const finalizeSig = "5FinalizeL1Sig11111111111111111111111111111111111111111111111111";
    l1.addTransaction(
      finalizeSig,
      [finalizedL1.roomAddress],
      wrapProgramLogs(["Program log: Instruction: FinalizeRoom"]),
      { emitLogs: false },
    );
    const cashOutSig = "5CashOutL1Sig111111111111111111111111111111111111111111111111111";
    l1.addTransaction(
      cashOutSig,
      [finalizedL1.roomAddress],
      wrapProgramLogs([
        encodeEventLog("creatureCashedOut", {
          room: finalizedL1.roomAddress,
          creatureId: new BN(500),
          owner: finalizedL1.authorities[2]!,
          recipient: finalizedL1.authorities[2]!,
          asset: asset500,
        }),
      ]),
      { emitLogs: false },
    );
    await seedAccounts(l1, finalizedL1, { owner: SNATCHERS_PROGRAM_ID, notify: true });
    await flushMicrotasks();

    // Room must be settled, untracked, with L1 commit signature and full pre-cash-out net worth!
    const roomRow = store.rooms.get("1")!;
    expect(roomRow.status).toBe("settled");
    expect(roomRow.winner).toBe(finalizedL1.authorities[2]!.toBase58());
    expect(roomRow.commitSignatures).toContain(finalizeSig);
    expect(tracker.getTrackedRoomIds()).toEqual([]);
    expect(tracker.getSettledRoomIds()).toEqual([1n]);

    const finalResults = store.resultsForRoom(1n);
    const winnerRow = finalResults[0]!;
    expect(winnerRow.baseIdx).toBe(2);
    expect(winnerRow.netWorthMilli).toBe(600_000n); // 180_000 cash + 420_000 Couchbear
    expect(winnerRow.steals).toBe(1);
    expect(winnerRow.biggestStealValueMilli).toBe(420_000n);
    expect(winnerRow.creaturesCashedOut).toBe(1);
    expect(winnerRow.cashedOutAssets).toEqual([asset500.toBase58()]);

    const seat0Row = finalResults.find((r) => r.baseIdx === 0)!;
    expect(seat0Row.stolenFrom).toBe(1);
    expect(seat0Row.tags).toBe(1);
    expect(seat0Row.netWorthMilli).toBe(242_000n); // 200_000 cash + 42_000 Toastrat

    await tracker.stop();
    expect(er.activeListenerCount).toBe(0);
    expect(l1.activeListenerCount).toBe(0);
  });

  it("recovers a room that ended while the watcher was down, including post-settlement cash_out recovery and incomplete net-worth warning", async () => {
    const { l1, connections, store, metrics, logger } = makeHarness();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const roomId = 20n;
      await setConfig(l1, 21n);

      // Room already finalized on L1 while watcher was down.
      // Seat 0 cashed out creature #901 (valid Metaplex Core Asset with Attributes on L1).
      // Seat 1 cashed out creature #902 (Asset account missing on L1 -> must log net_worth_incomplete).
      const finalized = makeRoomAccounts(
        roomId,
        { ended: {} },
        {
          seats: 2,
          startSlot: 500,
          endSlot: 6_500,
          players: {
            0: { cash: new BN(100_000) },
            1: { cash: new BN(150_000) },
          },
          bases: {
            0: { pedestals: [null, null, null, null, null, null] },
            1: { pedestals: [null, null, null, null, null, null] },
          },
        },
      );
      await seedAccounts(l1, finalized, { notify: false });

      const [asset901] = findCreatureAssetPda(901n);
      const [asset902] = findCreatureAssetPda(902n);
      l1.setAccount(
        asset901,
        buildCoreAssetBytes({
          Species: "Sprinkle Shark",
          Rarity: "Epic",
          Mutation: "Diamond",
        }),
        { notify: false },
      );

      l1.addTransaction(
        "5CashOutDown1111111111111111111111111111111111111111111111111111",
        [finalized.roomAddress],
        wrapProgramLogs([
          encodeEventLog("creatureCashedOut", {
            room: finalized.roomAddress,
            creatureId: new BN(901),
            owner: finalized.authorities[0]!,
            recipient: finalized.authorities[0]!,
            asset: asset901,
          }),
          encodeEventLog("creatureCashedOut", {
            room: finalized.roomAddress,
            creatureId: new BN(902),
            owner: finalized.authorities[1]!,
            recipient: finalized.authorities[1]!,
            asset: asset902,
          }),
        ]),
        { emitLogs: false },
      );

      const tracker = new RoomTracker({
        connections,
        store,
        metrics,
        logger,
        enableTimers: false,
      });
      await tracker.start();
      await tracker.pollLiveRooms();
      await flushMicrotasks();

      expect(store.rooms.get("20")?.status).toBe("settled");
      const rows = store.resultsForRoom(20n);
      expect(rows).toHaveLength(2);

      // Seat 0 recovered Sprinkle Shark (450_000) * Epic (4) * Diamond (3) * 70% = 3_780_000 + 100_000 = 3_880_000
      const seat0 = rows.find((r) => r.baseIdx === 0)!;
      expect(seat0.netWorthMilli).toBe(3_880_000n);
      expect(seat0.creaturesCashedOut).toBe(1);
      expect(seat0.mvpCreature).toEqual({
        species: 10,
        rarity: 2,
        mutation: 2,
        bank_value: 3_780_000,
      });

      // Seat 1 could not recover asset902 -> kept cash 150_000, logged net_worth_incomplete, tags=0 logged
      const seat1 = rows.find((r) => r.baseIdx === 1)!;
      expect(seat1.netWorthMilli).toBe(150_000n);
      expect(seat1.tags).toBe(0);
      expect(seat1.creaturesCashedOut).toBe(1);

      const warns = warnSpy.mock.calls.map((c) => String(c[0]));
      expect(warns.some((line) => line.includes("net_worth_incomplete"))).toBe(true);
      expect(warns.some((line) => line.includes("tags_not_available"))).toBe(true);

      await tracker.stop();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("closes aborted lobbies in DB (status='settled', winner=null, no results) so they leave the lobby list", async () => {
    const { l1, store, clock, createTracker } = makeControlledHarness();
    const roomId = 30n;
    await setConfig(l1, 31n);

    const lobby = makeRoomAccounts(roomId, { lobby: {} }, { seats: 4 });
    await seedAccounts(l1, lobby, { notify: false });

    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    expect(store.rooms.get("30")?.status).toBe("lobby");

    // Simulate `abort_room` + `finalize_room` closing the Room account on L1.
    l1.deleteAccount(lobby.roomAddress);
    for (let observation = 0; observation < 3; observation++) {
      expect(store.rooms.get("30")?.status).toBe("lobby");
      await tracker.runDiscoveryCycle();
      clock.ms += 15_000;
    }

    const closed = store.rooms.get("30")!;
    expect(closed.status).toBe("settled");
    expect(closed.winner).toBeNull();
    expect(closed.endedAt).not.toBeNull();
    expect(store.resultsForRoom(30n)).toEqual([]);
    expect(tracker.getTrackedRoomIds()).toEqual([]);

    await tracker.stop();
  });

  it("survives restarts in lobby, running, settling, and settled phases without regressing or duplicating rows", async () => {
    const { l1, er, connections, store, metrics, logger } = makeHarness();
    const roomId = 40n;
    await setConfig(l1, 41n);

    // Phase 1: start in lobby, then stop (restart 1)
    const lobby = makeRoomAccounts(roomId, { lobby: {} }, { seats: 2 });
    await seedAccounts(l1, lobby, { notify: false });

    const t1 = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
    await t1.start();
    await flushMicrotasks();
    expect(store.rooms.get("40")?.status).toBe("lobby");
    await t1.stop();

    // Phase 2: while down, room delegates & starts running + steal happens on ER -> restart 2
    const cSteal = testCreature(401, { species: 4, rarity: 1, mutation: 0 }); // 112_000
    const runningEr = makeRoomAccounts(
      roomId,
      { running: {} },
      {
        seats: 2,
        delegationComplete: true,
        startSlot: 100,
        endSlot: 6_100,
        bases: { 1: { pedestals: [cSteal, null, null, null, null, null] } },
      },
    );
    await seedAccounts(l1, { ...lobby, room: { ...lobby.room, delegationComplete: true } }, {
      owner: DELEGATION_PROGRAM_ID,
      notify: false,
    });
    await seedAccounts(er, runningEr, { notify: false });
    er.addTransaction(
      "5BackfillStealSig11111111111111111111111111111111111111111111111",
      [runningEr.roomAddress, runningEr.basePdas[0]!],
      wrapProgramLogs([
        encodeEventLog("creatureStolen", {
          room: runningEr.roomAddress,
          creatureId: new BN(401),
          fromBase: 0,
          toBase: 1,
          thief: runningEr.authorities[1]!,
          victim: runningEr.authorities[0]!,
          stealCount: 1,
          committed: false,
        }),
      ]),
      { emitLogs: false },
    );

    const t2 = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
    await t2.start();
    await flushMicrotasks();
    expect(store.rooms.get("40")?.status).toBe("running");

    // Ring bell -> settling -> stop (restart 3)
    const settlingEr = makeRoomAccounts(
      roomId,
      { settling: {} },
      {
        seats: 2,
        delegationComplete: true,
        startSlot: 100,
        endSlot: 6_100,
        bases: { 1: { pedestals: [cSteal, null, null, null, null, null] } },
      },
    );
    await seedAccounts(er, settlingEr, { slot: 6_100 });
    await t2.pollLiveRooms();
    expect(store.rooms.get("40")?.status).toBe("ended");
    expect(store.resultsForRoom(40n).find((r) => r.baseIdx === 1)?.steals).toBe(1);
    await t2.stop();

    // Phase 3: while down, L1 finalizes -> restart 3 settles it
    const finalizedL1 = makeRoomAccounts(
      roomId,
      { ended: {} },
      {
        seats: 2,
        delegationComplete: false,
        startSlot: 100,
        endSlot: 6_100,
        bases: { 1: { pedestals: [cSteal, null, null, null, null, null] } },
      },
    );
    await seedAccounts(l1, finalizedL1, { owner: SNATCHERS_PROGRAM_ID, notify: false });

    const t3 = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
    await t3.start();
    await flushMicrotasks();
    expect(store.rooms.get("40")?.status).toBe("settled");
    await t3.stop();

    // Phase 4: restart 4 after settled must NOT perform any write for room 40
    const opsBefore = store.operations.length;
    const t4 = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
    await t4.start();
    await flushMicrotasks();
    expect(store.operations.length).toBe(opsBefore);
    await t4.stop();
  });

  it("finds a steal that happened while the ER did not answer, and ignores out-of-order reads", async () => {
    const { l1, er, connections, store, metrics, logger } = makeHarness();
    const roomId = 50n;
    await setConfig(l1, 51n);

    const runningEr = makeRoomAccounts(
      roomId,
      { running: {} },
      { seats: 2, delegationComplete: true, startSlot: 200, endSlot: 6_200 },
    );
    await seedAccounts(l1, runningEr, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, runningEr, { slot: 210, notify: false });

    const tracker = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    expect(store.rooms.get("50")?.status).toBe("running");

    // The ER stops answering, and a creature nobody has seen yet is stolen meanwhile.
    const read = vi.spyOn(er, "readAccounts").mockRejectedValueOnce(RPC_429());
    await tracker.pollLiveRooms();
    expect(metrics.getSnapshot().connections.er).toBe("disconnected");

    const missedCreature = testCreature(550, {
      species: 3,
      rarity: 1,
      mutation: 0,
      stealCount: 1,
    }); // 84_000
    const missedSig = "5MissedStealSig1111111111111111111111111111111111111111111111111";
    er.addTransaction(
      missedSig,
      [runningEr.roomAddress, runningEr.basePdas[0]!],
      wrapProgramLogs([
        encodeEventLog("creatureStolen", {
          room: runningEr.roomAddress,
          creatureId: new BN(550),
          fromBase: 1,
          toBase: 0,
          thief: runningEr.authorities[0]!,
          victim: runningEr.authorities[1]!,
          stealCount: 1,
          committed: false,
        }),
      ]),
      { emitLogs: false },
    );
    const updatedBase0: BaseAccount = {
      ...runningEr.bases[0]!,
      pedestals: [missedCreature, null, null, null, null, null],
    };
    er.setAccount(runningEr.basePdas[0]!, await encodeBase(updatedBase0), {
      slot: 300,
      notify: false,
    });

    await tracker.pollLiveRooms();
    expect(metrics.getSnapshot().connections.er).toBe("connected");

    // An answer from an older slot (150 < 300) with the old lobby state must NOT regress!
    const staleLobbyRoom: RoomAccount = { ...runningEr.room, state: { lobby: {} } };
    const newestSlot = er.slot;
    er.setAccount(runningEr.roomAddress, await encodeRoom(staleLobbyRoom), { slot: 150 });
    er.slot = 150;
    await tracker.pollLiveRooms();
    er.slot = newestSlot;
    expect(store.rooms.get("50")?.status).toBe("running");

    // Settle and verify the backfilled steal was captured exactly once
    const settlingEr = makeRoomAccounts(
      roomId,
      { settling: {} },
      {
        seats: 2,
        delegationComplete: true,
        startSlot: 200,
        endSlot: 6_200,
        bases: { 0: { pedestals: [missedCreature, null, null, null, null, null] } },
      },
    );
    await seedAccounts(er, settlingEr, { slot: 6_200 });
    await tracker.pollLiveRooms();
    expect(read).toHaveBeenCalled();

    const seat0 = store.resultsForRoom(50n).find((r) => r.baseIdx === 0)!;
    expect(seat0.steals).toBe(1);
    expect(seat0.biggestStealValueMilli).toBe(84_000n);

    await tracker.stop();
  });

  it("recovers cleanly when the database goes down and comes back", async () => {
    const { l1, connections, store, metrics, logger } = makeHarness();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const roomId = 60n;
      await setConfig(l1, 61n);

      const finalized = makeRoomAccounts(roomId, { ended: {} }, { seats: 2 });
      await seedAccounts(l1, finalized, { notify: false });

      store.down = true;
      const tracker = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
      await tracker.start();
      await tracker.pollLiveRooms();
      await flushMicrotasks();

      expect(store.rooms.size).toBe(0);
      expect(metrics.getSnapshot().counters.dbWriteErrors).toBeGreaterThan(0);

      // DB recovers -> next discovery cycle writes room + results and settles it.
      store.down = false;
      await tracker.runDiscoveryCycle();
      await flushMicrotasks();

      expect(store.rooms.get("60")?.status).toBe("settled");
      expect(store.resultsForRoom(60n)).toHaveLength(2);

      await tracker.stop();
    } finally {
      errSpy.mockRestore();
    }
  });

  it("allows two RoomTrackers to watch the same room simultaneously without corrupting results", async () => {
    const { l1, er, connections, store, logger } = makeHarness();
    const roomId = 70n;
    await setConfig(l1, 71n);

    const finalized = makeRoomAccounts(
      roomId,
      { ended: {} },
      {
        seats: 2,
        players: {
          0: { cash: new BN(300_000) },
          1: { cash: new BN(200_000) },
        },
      },
    );
    await seedAccounts(l1, finalized, { notify: false });
    await seedAccounts(er, finalized, { notify: false });

    const watcherA = new RoomTracker({
      connections,
      store,
      logger,
      enableTimers: false,
    });
    const watcherB = new RoomTracker({
      connections,
      store,
      logger,
      enableTimers: false,
    });

    await Promise.all([watcherA.start(), watcherB.start()]);
    await flushMicrotasks();

    expect(store.rooms.get("70")?.status).toBe("settled");
    expect(store.rooms.get("70")?.winner).toBe(finalized.authorities[0]!.toBase58());
    expect(store.resultsForRoom(70n)).toHaveLength(2);

    await Promise.all([watcherA.stop(), watcherB.stop()]);
  });

  it("does not block a room's queue when the ER has not mirrored it yet", async () => {
    const { l1, er, connections, store, metrics, logger } = makeHarness();
    await setConfig(l1, 81n);
    const running = makeRoomAccounts(80n, { running: {} }, { seats: 2, delegationComplete: true });
    await seedAccounts(l1, running, { owner: DELEGATION_PROGRAM_ID, notify: false });

    const tracker = new RoomTracker({ connections, store, metrics, logger, enableTimers: false });
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();

    await seedAccounts(er, running);
    await tracker.pollLiveRooms();
    expect(store.rooms.get("80")?.status).toBe("running");
    await tracker.stop();
  });

  it("reports degraded when the chain was never read within the lag limit", () => {
    let nowMs = 1_700_000_000_000;
    const metrics = new WatcherMetrics({ maxLagMs: 10_000, now: () => nowMs });
    expect(metrics.getSnapshot()).toMatchObject({ ok: true, lagMs: null });
    nowMs += 10_001;
    expect(metrics.getSnapshot()).toMatchObject({ ok: false, status: "degraded", lagMs: null });
  });

  it("serves /healthz with last chain read, last write, rooms tracked, lag, and 503 on degraded/stopping", async () => {
    let nowMs = 1_700_000_000_000;
    const metrics = new WatcherMetrics({ maxLagMs: 10_000, now: () => nowMs });
    metrics.recordChainRead();
    metrics.recordDbWrite();
    metrics.setTrackedRoomIds([5n, 9n]);
    metrics.setSettledRoomsCount(3);
    metrics.setL1ConnectionState("connected");
    metrics.setErConnectionState("connected");

    const server = createHealthServer({ metrics });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      nowMs += 500;
      const okRes = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as Record<string, unknown>;
      expect(okBody.ok).toBe(true);
      expect(okBody.status).toBe("ok");
      expect(okBody.roomsTracked).toBe(2);
      expect(okBody.lagMs).toBe(500);
      expect(okBody.lastChainReadAt).toBeTypeOf("string");
      expect(okBody.lastWriteAt).toBeTypeOf("string");

      // Advance clock past maxLagMs -> degraded (503)
      nowMs += 20_000;
      const degradedRes = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(degradedRes.status).toBe(503);
      const degradedBody = (await degradedRes.json()) as Record<string, unknown>;
      expect(degradedBody.status).toBe("degraded");

      // Mark stopping -> stopping (503)
      metrics.markStopping();
      const stoppingRes = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(stoppingRes.status).toBe(503);
      const stoppingBody = (await stoppingRes.json()) as Record<string, unknown>;
      expect(stoppingBody.status).toBe("stopping");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("RoomTracker database writes", () => {
  async function startRunningRoom(roomId: bigint) {
    const harness = makeControlledHarness();
    const { l1, er, createTracker } = harness;
    await setConfig(l1, roomId + 1n);
    const running = makeRoomAccounts(
      roomId,
      { running: {} },
      { seats: 2, delegationComplete: true, startSlot: 200, endSlot: 6_200 },
    );
    await seedAccounts(l1, running, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, running, { slot: 210, notify: false });
    const tracker = createTracker();
    const movePlayer = async (step: number) => {
      const moved = { ...running.players[0]!, x: 100 + step, y: 200 + step };
      er.setAccount(running.playerPdas[0]!, await encodePlayerState(moved), { slot: 300 + step });
    };
    return { ...harness, running, tracker, movePlayer };
  }

  it("does the same work however often the players move, and writes the room once", async () => {
    const { er, store, metrics, tracker, movePlayer } = await startRunningRoom(100n);
    const upsert = vi.spyOn(store, "upsertRoom");
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();

    const read = vi.spyOn(er, "readAccounts");
    const recordChainRead = vi.spyOn(metrics, "recordChainRead");
    const accounts = getSnatchersCoder().accounts;
    const decode = vi.spyOn(accounts, "decode");
    const derive = vi.spyOn(SNATCHERS_PROGRAM_ID.constructor as never, "findProgramAddressSync");
    const work = [];
    let step = 0;
    for (const movesPerPoll of [1, 10, 100]) {
      for (const spy of [read, recordChainRead, decode]) spy.mockClear();
      for (let poll = 0; poll < 5; poll++) {
        for (let move = 0; move < movesPerPoll; move++) await movePlayer(step++);
        await tracker.pollLiveRooms();
      }
      await flushMicrotasks();
      work.push([read, recordChainRead, decode].map((spy) => spy.mock.calls.length));
    }

    // One request and one decoded player per poll. Nothing listens to single moves.
    expect(work).toEqual([[5, 5, 5], [5, 5, 5], [5, 5, 5]]);
    expect(derive).not.toHaveBeenCalled();
    expect(er.activeListenerCount).toBe(0);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(store.rooms.get("100")?.status).toBe("running");

    // Without any change there is nothing to decode at all.
    decode.mockClear();
    await tracker.pollLiveRooms();
    expect(decode).not.toHaveBeenCalled();
    await tracker.stop();
  });

  it("retries a failed or lost write", async () => {
    const { store, named, tracker, movePlayer } = await startRunningRoom(101n);
    const upsert = vi
      .spyOn(store, "upsertRoom")
      .mockRejectedValueOnce(new Error("DB down"))
      .mockResolvedValueOnce({ applied: false, status: "lobby", reason: "concurrent_update" });
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    expect(named("watcher_room_write_failed")).toHaveLength(1);
    expect(store.rooms.size).toBe(0);

    // The finished join lookup saved again and lost the race. The next snapshot gets through.
    expect(upsert).toHaveBeenCalledTimes(2);

    for (let step = 1; step <= 3; step++) {
      await movePlayer(step);
      await tracker.pollLiveRooms();
    }
    expect(store.rooms.get("101")?.status).toBe("running");
    expect(upsert).toHaveBeenCalledTimes(3);
    await tracker.stop();
  });

  it("saves the ended room again only when the results change, and retries a failed save", async () => {
    const { er, store, clock, named, running, tracker } = await startRunningRoom(102n);
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();

    const save = vi
      .spyOn(store, "saveRoomWithResults")
      .mockRejectedValueOnce(new Error("DB down"));
    const settling = { ...running, room: { ...running.room, state: { settling: {} } } };
    er.setAccount(running.roomAddress, await encodeRoom(settling.room), { slot: 6_200 });
    await tracker.pollLiveRooms();
    expect(named("watcher_ended_results_write_failed")).toHaveLength(1);
    expect(store.rooms.get("102")?.status).toBe("running");

    // Nothing changes on the ER any more, so the quiet room is handled again on its own.
    for (let resync = 0; resync < 5; resync++) {
      clock.ms += 30_000;
      await tracker.runPeriodicResync();
    }
    expect(store.rooms.get("102")?.status).toBe("ended");
    expect(save).toHaveBeenCalledTimes(2);

    const richer = { ...running.players[1]!, cash: new BN(500_000) };
    er.setAccount(running.playerPdas[1]!, await encodePlayerState(richer), { slot: 6_210 });
    await tracker.pollLiveRooms();
    expect(save).toHaveBeenCalledTimes(3);
    expect(store.resultsForRoom(102n)[0]?.finalCashMilli).toBe(500_000n);
    await tracker.stop();
  });

  it("keeps the last known seat counts when the lobby seats cannot be read", async () => {
    const { l1, store, createTracker } = makeControlledHarness();
    await setConfig(l1, 104n);
    const lobby = makeRoomAccounts(103n, { lobby: {} }, { seats: 4 });
    await seedAccounts(l1, lobby, { notify: false });
    const tracker = createTracker();
    await tracker.start();

    vi.spyOn(l1, "getMultipleAccountsInfo").mockRejectedValueOnce(RPC_429());
    await tracker.runDiscoveryCycle();
    expect(store.rooms.get("103")).toMatchObject({ humans: 1, bots: 3 });
    expect(store.operations).toEqual(["rooms:103:lobby"]);
    await tracker.stop();
  });
});

describe("RoomTracker missing rooms", () => {
  async function startLobby(roomId: bigint) {
    const harness = makeControlledHarness();
    const { l1, clock, createTracker } = harness;
    await setConfig(l1, roomId + 1n);
    const lobby = makeRoomAccounts(roomId, { lobby: {} }, { seats: 2 });
    await seedAccounts(l1, lobby, { notify: false });
    const tracker = createTracker();
    await tracker.start();
    const pollAfter = async (ms: number) => {
      clock.ms += ms;
      await tracker.pollPendingSettlements();
    };
    return { ...harness, lobby, tracker, pollAfter };
  }

  it("needs both three misses and 30 seconds before it closes a lobby", async () => {
    const { l1, store, lobby, tracker, pollAfter } = await startLobby(110n);
    l1.deleteAccount(lobby.roomAddress);

    for (let poll = 0; poll < 9; poll++) await pollAfter(3_000);
    expect(store.rooms.get("110")?.status).toBe("lobby");
    await pollAfter(6_000);
    expect(store.rooms.get("110")?.status).toBe("settled");
    await tracker.stop();
  });

  it("does not close a lobby after two misses, however far apart", async () => {
    const { l1, store, lobby, tracker, pollAfter } = await startLobby(111n);
    l1.deleteAccount(lobby.roomAddress);
    await pollAfter(0);
    await pollAfter(60_000);
    expect(store.rooms.get("111")?.status).toBe("lobby");
    await tracker.stop();
  });

  it.each(["l1", "er"] as const)("starts counting again after a sighting on %s", async (layer) => {
    const harness = await startLobby(112n);
    const { l1, store, lobby, tracker, pollAfter } = harness;
    const roomData = await encodeRoom(lobby.room);
    l1.deleteAccount(lobby.roomAddress);
    await pollAfter(0);
    await pollAfter(20_000);

    harness[layer].setAccount(lobby.roomAddress, roomData, { notify: false });
    await pollAfter(20_000);
    harness[layer].deleteAccount(lobby.roomAddress);

    await pollAfter(1_000);
    await pollAfter(20_000);
    expect(store.rooms.get("112")?.status).toBe("lobby");
    await pollAfter(20_000);
    expect(store.rooms.get("112")?.status).toBe("settled");
    await tracker.stop();
  });

  it("treats an ER read error as unknown, not as absent", async () => {
    const { l1, er, store, lobby, tracker, pollAfter } = await startLobby(113n);
    l1.deleteAccount(lobby.roomAddress);
    const read = vi.spyOn(er, "getAccountInfo").mockRejectedValue(RPC_429());
    for (let poll = 0; poll < 5; poll++) await pollAfter(20_000);
    expect(store.rooms.get("113")?.status).toBe("lobby");

    read.mockRestore();
    await pollAfter(20_000);
    await pollAfter(20_000);
    expect(store.rooms.get("113")?.status).toBe("lobby");
    await pollAfter(20_000);
    expect(store.rooms.get("113")?.status).toBe("settled");
    await tracker.stop();
  });

  it.each(["running", "ended"] as const)(
    "never closes a room that the database has as %s",
    async (status) => {
      const { l1, store, clock, createTracker } = makeControlledHarness();
      await setConfig(l1, 115n);
      store.rooms.set("114", storedRoom(114n, status));
      const tracker = createTracker();
      await tracker.start();
      for (let poll = 0; poll < 6; poll++) {
        clock.ms += 20_000;
        await tracker.runDiscoveryCycle();
      }
      expect(store.rooms.get("114")?.status).toBe(status);
      expect(store.operations).toEqual([]);
      await tracker.stop();
    },
  );

  it.each(["running", "settling"] as const)(
    "never closes a room that was seen %s, even if that was never saved",
    async (state) => {
      const { l1, er, store, lobby, tracker, pollAfter } = await startLobby(116n);
      vi.spyOn(store, "upsertRoom").mockRejectedValue(new Error("DB down"));
      const live = makeRoomAccounts(116n, { [state]: {} } as unknown as RoomAccount["state"], {
        seats: 2,
        delegationComplete: true,
      });
      await seedAccounts(l1, lobby, { owner: DELEGATION_PROGRAM_ID, notify: false });
      await seedAccounts(er, live, { notify: false });
      await pollAfter(0);
      await flushMicrotasks();
      vi.restoreAllMocks();

      l1.deleteAccount(lobby.roomAddress);
      er.deleteAccount(lobby.roomAddress);
      for (let poll = 0; poll < 6; poll++) await pollAfter(20_000);
      expect(store.rooms.get("116")?.status).toBe("lobby");
      await tracker.stop();
    },
  );

  it("does not close a lobby that another watcher already saw running", async () => {
    const { l1, store, lobby, tracker, pollAfter } = await startLobby(117n);
    store.rooms.set("117", storedRoom(117n, "running"));
    l1.deleteAccount(lobby.roomAddress);
    for (let poll = 0; poll < 6; poll++) await pollAfter(20_000);
    expect(store.rooms.get("117")?.status).toBe("running");
    await tracker.stop();
  });

  it("does not close a delegated room whose state it never saw", async () => {
    const { l1, store, clock, createTracker } = makeControlledHarness();
    await setConfig(l1, 119n);
    const room = makeRoomAccounts(118n, { lobby: {} }, { seats: 2 });
    await seedAccounts(l1, room, { owner: DELEGATION_PROGRAM_ID, notify: false });
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();

    l1.deleteAccount(room.roomAddress);
    for (let poll = 0; poll < 6; poll++) {
      clock.ms += 20_000;
      await tracker.pollPendingSettlements();
    }
    expect(store.operations).toEqual([]);
    await tracker.stop();
  });

  it("retries on the next poll when the ended room is missing from the settlement read", async () => {
    const { l1, store, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 120n);
    const ended = makeRoomAccounts(119n, { ended: {} }, { seats: 2 });
    await seedAccounts(l1, ended, { notify: false });
    vi.spyOn(l1, "getAccountInfoAndContext").mockResolvedValueOnce({
      context: { slot: 1 },
      value: null,
    });

    const tracker = createTracker();
    await tracker.start();
    expect(named("watcher_l1_finalize_room_missing")).toHaveLength(1);
    expect(store.operations).toEqual([]);

    await tracker.pollPendingSettlements();
    expect(store.rooms.get("119")?.status).toBe("settled");
    expect(store.resultsForRoom(119n)).toHaveLength(2);
    await tracker.stop();
  });
});

describe("RoomTracker settlement reads", () => {
  /** An ended room whose seat 0 cashed out creature #901 (3_780_000 milli-cash). */
  async function seedCashedOutRoom(roomId: bigint) {
    const harness = makeControlledHarness();
    const { l1, clock, createTracker } = harness;
    await setConfig(l1, roomId + 1n);
    const ended = makeRoomAccounts(
      roomId,
      { ended: {} },
      { seats: 2, players: { 0: { cash: new BN(100_000) }, 1: { cash: new BN(150_000) } } },
    );
    await seedAccounts(l1, ended, { notify: false });
    const [asset] = findCreatureAssetPda(901n);
    l1.setAccount(
      asset,
      buildCoreAssetBytes({ Species: "Sprinkle Shark", Rarity: "Epic", Mutation: "Diamond" }),
      { notify: false },
    );
    l1.addTransaction("setup", [ended.roomAddress], [
      "Program log: Instruction: DelegateRoom",
    ]);
    l1.addTransaction(
      "finalize",
      [ended.roomAddress],
      wrapProgramLogs(["Program log: Instruction: FinalizeRoom"]),
    );
    l1.addTransaction("cashout", [ended.roomAddress], cashOutLogs(ended, 901, 0));

    const tracker = createTracker();
    const pollAfter = async (ms: number) => {
      clock.ms += ms;
      await tracker.pollPendingSettlements();
    };
    const expectCorrectResult = () => {
      const room = harness.store.rooms.get(roomId.toString(10));
      expect(room?.status).toBe("settled");
      expect(room?.commitSignatures).toEqual(["finalize"]);
      expect(harness.store.resultsForRoom(roomId)[0]).toMatchObject({
        baseIdx: 0,
        netWorthMilli: 3_880_000n,
        cashedOutAssets: [asset.toBase58()],
      });
      expect(harness.named("settled_with_incomplete_history")).toEqual([]);
    };
    return { ...harness, ended, asset, tracker, pollAfter, expectCorrectResult };
  }

  it.each(["getSignaturesForAddress", "getTransaction"] as const)(
    "waits and settles correctly after one 429 from %s",
    async (method) => {
      const { l1, store, tracker, pollAfter, expectCorrectResult } = await seedCashedOutRoom(130n);
      const read = vi.spyOn(l1, method).mockRejectedValueOnce(RPC_429());
      await tracker.start();
      expect(store.rooms.get("130")?.status).toBe("ended");

      // The backoff holds the next poll back.
      const reads = read.mock.calls.length;
      await pollAfter(1_000);
      expect(read).toHaveBeenCalledTimes(reads);

      await pollAfter(1_000);
      expectCorrectResult();
      await tracker.stop();
    },
  );

  it("waits when a listed transaction is not available on the node yet", async () => {
    const { l1, store, tracker, pollAfter, expectCorrectResult } = await seedCashedOutRoom(131n);
    vi.spyOn(l1, "getTransaction").mockResolvedValueOnce(null);
    await tracker.start();
    expect(store.rooms.get("131")?.status).toBe("ended");
    await pollAfter(2_000);
    expectCorrectResult();
    await tracker.stop();
  });

  it("waits when the traits of a cashed-out creature cannot be read", async () => {
    const { l1, asset, store, tracker, pollAfter, expectCorrectResult } =
      await seedCashedOutRoom(132n);
    const original = l1.getMultipleAccountsInfo.bind(l1);
    let failures = 0;
    vi.spyOn(l1, "getMultipleAccountsInfo").mockImplementation(async (addresses) => {
      if (addresses[0]?.equals(asset) && failures++ === 0) throw RPC_429();
      return original(addresses);
    });
    await tracker.start();
    expect(store.rooms.get("132")?.status).toBe("ended");
    await pollAfter(2_000);
    expectCorrectResult();
    await tracker.stop();
  });

  it("waits when a seat account is missing from the L1 snapshot", async () => {
    const { l1, store, tracker, pollAfter, expectCorrectResult } = await seedCashedOutRoom(133n);
    vi.spyOn(l1, "getMultipleAccountsInfoAndContext").mockResolvedValueOnce({
      context: { slot: 1 },
      value: [null, null, null, null],
    });
    await tracker.start();
    expect(store.operations).toEqual([]);
    await pollAfter(2_000);
    expectCorrectResult();
    await tracker.stop();
  });

  it("settles anyway after ten failed attempts and says so", async () => {
    const { l1, store, named, ended, tracker, pollAfter } = await seedCashedOutRoom(134n);
    const read = vi.spyOn(l1, "getSignaturesForAddress").mockRejectedValue(RPC_429());
    await tracker.start();
    for (let attempt = 2; attempt <= 9; attempt++) await pollAfter(30_000);
    const roomReads = read.mock.calls.filter(([address]) => address.equals(ended.roomAddress));
    expect(roomReads).toHaveLength(9);
    expect(store.rooms.get("134")?.status).toBe("ended");
    expect(named("settled_with_incomplete_history")).toEqual([]);

    await pollAfter(30_000);
    expect(store.rooms.get("134")?.status).toBe("settled");
    expect(named("settled_with_incomplete_history")).toEqual([
      expect.objectContaining({ roomId: "134", attempts: 10, l1HistoryRead: false }),
    ]);
    await tracker.stop();
  });

  it("reads version 1 transactions, which the ER uses for its commits", async () => {
    const { l1, er, store, named, ended, tracker } = await seedCashedOutRoom(138n);
    const commitLogs = [
      ...wrapProgramLogs([], DELEGATION_PROGRAM_ID),
      ...wrapProgramLogs(["Program log: Instruction: ProcessUndelegation"]),
    ];
    l1.addTransaction("commit-v1", [ended.roomAddress], commitLogs, { version: 1 });
    er.addTransaction("mirror-v1", [ended.roomAddress], [], { version: 1 });

    await tracker.start();
    expect(store.rooms.get("138")?.status).toBe("settled");
    expect(store.rooms.get("138")?.commitSignatures).toEqual(["commit-v1", "finalize"]);
    expect(named("watcher_settlement_retry_scheduled")).toEqual([]);
    await tracker.stop();
  });

  it("treats an RPC error response like a failed read", async () => {
    const { l1, store, tracker, pollAfter, expectCorrectResult } = await seedCashedOutRoom(139n);
    vi.spyOn(l1, "_rpcRequest").mockResolvedValueOnce({
      error: { code: -32005, message: "Node is behind" },
    });
    await tracker.start();
    expect(store.rooms.get("139")?.status).toBe("ended");
    await pollAfter(2_000);
    expectCorrectResult();
    await tracker.stop();
  });

  it("does not read older setup transactions when it retries", async () => {
    const { l1, ended, tracker, pollAfter, expectCorrectResult } = await seedCashedOutRoom(135n);
    const original = l1.getTransaction.bind(l1);
    const failOnce = new Set(["cashout"]);
    const read = vi.spyOn(l1, "getTransaction").mockImplementation(async (signature) => {
      if (failOnce.delete(signature)) throw RPC_429();
      return original(signature);
    });
    const list = l1.getSignaturesForAddress.bind(l1);
    vi.spyOn(l1, "getSignaturesForAddress").mockImplementation(async (address) => [
      ...(await list(address)),
      ...(address.equals(ended.roomAddress)
        ? [{ signature: "older-join", slot: 1, err: null, memo: null, blockTime: null }]
        : []),
    ]);
    await tracker.start();
    await pollAfter(2_000);
    expectCorrectResult();
    const roomReads = read.mock.calls.map(([signature]) => signature);
    expect(roomReads.filter((signature) => !signature.startsWith("join-"))).toEqual([
      "cashout",
      "finalize",
      "setup",
      "cashout",
    ]);
    await tracker.stop();
  });

  it("does not seal a room when a shutdown interrupts the scan", async () => {
    const { l1, store, tracker } = await seedCashedOutRoom(136n);
    const original = l1.getTransaction.bind(l1);
    let stopped: Promise<void> | undefined;
    vi.spyOn(l1, "getTransaction").mockImplementation(async (signature) => {
      stopped ??= tracker.stop();
      return original(signature);
    });
    await tracker.start();
    await stopped;
    expect(stopped).toBeDefined();
    expect(store.operations).toEqual([]);
  });

  it("reads an ER steal again when its transaction could not be read", async () => {
    const { l1, er, store, ended, tracker, pollAfter, expectCorrectResult } =
      await seedCashedOutRoom(137n);
    for (const [index, signature] of ["steal-error", "steal-null"].entries()) {
      er.addTransaction(
        signature,
        [ended.roomAddress, ended.basePdas[0]!],
        wrapProgramLogs([
          encodeEventLog("creatureStolen", {
            room: ended.roomAddress,
            creatureId: new BN(901),
            fromBase: 1,
            toBase: 0,
            thief: ended.authorities[0]!,
            victim: ended.authorities[1]!,
            stealCount: index + 1,
            committed: false,
          }),
        ]),
      );
    }
    vi.spyOn(er, "getTransaction").mockResolvedValueOnce(null).mockRejectedValueOnce(RPC_429());
    await tracker.start();
    expect(store.rooms.get("137")?.status).toBe("ended");
    expect(store.resultsForRoom(137n)[0]?.steals).toBe(0);

    await pollAfter(2_000);
    expectCorrectResult();
    expect(store.resultsForRoom(137n)[0]?.steals).toBe(2);
    expect(l1.activeListenerCount).toBeGreaterThan(0);
    await tracker.stop();
  });
});

describe("RoomTracker steals and tags between two reads", () => {
  const prize = testCreature(800, { species: 6, rarity: 2, mutation: 0 }); // 420_000
  const free = { stunnedUntilSlot: new BN(0), carrying: null };
  const pedestals = (creature: typeof prize | null) => ({
    pedestals: [creature, null, null, null, null, null],
  });

  /** A running round with the prize on the base of seat 0, read once at slot 1_000. */
  async function startRound(roomId: bigint) {
    const harness = makeControlledHarness();
    const { l1, er, store, clock, createTracker } = harness;
    await setConfig(l1, roomId + 1n);
    const round = makeRoomAccounts(roomId, { running: {} }, {
      seats: 3,
      delegationComplete: true,
      startSlot: 900,
      endSlot: 6_900,
      bases: { 0: pedestals(prize) },
    });
    await seedAccounts(l1, round, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, round, { slot: 1_000 });
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    // The first read looks at the round so far. Nothing happened in it.
    const later = async (ms: number) => {
      clock.ms += ms;
      await tracker.runPeriodicResync();
      await flushMicrotasks();
    };
    clock.ms += 3_000;
    await see(1_001, {});
    const history = vi.spyOn(er, "getSignaturesForAddress");

    type SeatChange = { player?: Partial<PlayerStateAccount>; base?: Partial<BaseAccount> };
    async function see(slot: number, seats: Record<number, SeatChange>, state = "running") {
      const room = { ...round.room, state: { [state]: {} } as RoomAccount["state"], tick: new BN(slot) };
      er.setAccount(round.roomAddress, await encodeRoom(room), { slot });
      for (const [key, { player, base }] of Object.entries(seats)) {
        const seat = Number(key);
        Object.assign(round.players[seat]!, player);
        Object.assign(round.bases[seat]!, base);
        er.setAccount(round.playerPdas[seat]!, await encodePlayerState(round.players[seat]!), { slot });
        er.setAccount(round.basePdas[seat]!, await encodeBase(round.bases[seat]!), { slot });
      }
      await tracker.pollLiveRooms();
      await flushMicrotasks();
    }
    const addRaid = (signature: string, slot: number, logs: string[], message?: FakeMessage) => {
      er.slot = slot - 1;
      er.addTransaction(signature, [round.roomAddress, ...round.basePdas], logs, { message });
    };
    const ringBell = async (slot: number) => {
      clock.ms += 3_000;
      await see(slot, {}, "settling");
      const row = (seat: number) =>
        store.resultsForRoom(roomId).find((result) => result.baseIdx === seat)!;
      return { row };
    };
    return { ...harness, round, tracker, history, see, addRaid, ringBell, later };
  }

  it("counts raids from the state alone while it sees every step", async () => {
    const { er, history, see, ringBell, tracker } = await startRound(170n);
    const transactions = vi.spyOn(er, "getTransaction");
    // Seat 1 grabs and is tagged, then seat 2 steals from seat 0, and seat 1 from seat 2.
    await see(1_100, { 0: { base: pedestals(null) }, 1: { player: { carrying: testCarried(prize, "stolen", 0, 0) } } });
    await see(1_200, { 0: { base: pedestals(prize) }, 1: { player: { ...free, stunnedUntilSlot: new BN(1_340) } } });
    await see(1_300, { 0: { base: pedestals(null) }, 2: { player: { carrying: testCarried(prize, "stolen", 0, 0) } } });
    const once = { ...prize, stealCount: 1 };
    await see(1_400, { 2: { player: free, base: pedestals(once) } });
    await see(1_500, { 2: { base: pedestals(null) }, 1: { player: { carrying: testCarried(once, "stolen", 2, 0) } } });
    await see(1_600, { 1: { player: { carrying: null }, base: pedestals({ ...prize, stealCount: 2 }) } });
    const { row } = await ringBell(1_700);

    expect(row(0)).toMatchObject({ steals: 0, stolenFrom: 1, tags: 1 });
    expect(row(1)).toMatchObject({ steals: 1, stolenFrom: 0, biggestStealValueMilli: 420_000n });
    expect(row(2)).toMatchObject({ steals: 1, stolenFrom: 1, biggestStealValueMilli: 420_000n });
    expect(history).not.toHaveBeenCalled();
    expect(transactions).not.toHaveBeenCalled();
    await tracker.stop();
  });

  it("reads the transactions when a grab and its tag fall between two reads", async () => {
    const { round, history, see, addRaid, ringBell, tracker, named } = await startRound(171n);
    const accounts = [
      round.authorities[0]!,
      round.roomAddress,
      round.playerPdas[0]!,
      SNATCHERS_PROGRAM_ID,
      round.basePdas[0]!,
      round.playerPdas[1]!,
      round.basePdas[1]!,
    ];
    addRaid("tag", 1_050, [], {
      accountKeys: accounts.map((address) => address.toBase58()),
      instructions: [
        { programIdIndex: 3, accounts: accounts.map((_, index) => index), data: tagInstructionData(1) },
      ],
    });
    await see(1_100, { 1: { player: { stunnedUntilSlot: new BN(1_200) } } });
    const { row } = await ringBell(1_200);
    expect(row(0)).toMatchObject({ tags: 1, steals: 0 });
    expect(history.mock.calls.map(([address]) => String(address))).toContain(
      round.basePdas[0]!.toBase58(),
    );
    expect(named("tags_not_available")).toEqual([]);
    await tracker.stop();
  });

  it("does not guess a tag whose transaction is gone", async () => {
    const { see, ringBell, tracker, named } = await startRound(172n);
    await see(1_100, { 1: { player: { stunnedUntilSlot: new BN(1_200) } } });
    const { row } = await ringBell(1_200);
    expect([0, 1, 2].map((seat) => row(seat).tags)).toEqual([0, 0, 0]);
    expect(named("tags_not_available")).toHaveLength(1);
    await tracker.stop();
  });

  it("reads the transactions when a stolen creature is stored and sold at once", async () => {
    const { round, see, addRaid, later, ringBell, tracker } = await startRound(173n);
    await see(1_100, { 0: { base: pedestals(null) }, 1: { player: { carrying: testCarried(prize, "stolen", 0, 0) } } });
    addRaid(
      "deposit",
      1_150,
      wrapProgramLogs([
        encodeEventLog("creatureStolen", {
          room: round.roomAddress,
          creatureId: prize.id,
          fromBase: 0,
          toBase: 1,
          thief: round.authorities[1]!,
          victim: round.authorities[0]!,
          stealCount: 1,
          committed: true,
        }),
      ]),
    );
    await see(1_200, { 1: { player: { carrying: null, cash: new BN(540_000) } } });
    await later(30_000);
    const { row } = await ringBell(1_300);
    expect(row(1)).toMatchObject({ steals: 1, biggestStealValueMilli: 420_000n });
    expect(row(0)).toMatchObject({ steals: 0, stolenFrom: 1 });
    await tracker.stop();
  });
});

describe("RoomTracker final snapshot", () => {
  const prize = testCreature(700, { species: 6, rarity: 2, mutation: 0 }); // 420_000

  /** Rings the bell on the ER with one state, then finalizes on L1 with another. */
  async function settle(
    roomId: bigint,
    bell: Parameters<typeof makeRoomAccounts>[2],
    final: Parameters<typeof makeRoomAccounts>[2],
    options: { cashOutSeat?: number; missingOnEr?: "playerPdas" | "basePdas" } = {},
  ) {
    const harness = makeControlledHarness();
    const { l1, er, store, createTracker } = harness;
    await setConfig(l1, roomId + 1n);
    const settling = makeRoomAccounts(roomId, { settling: {} }, { seats: 2, ...bell });
    await seedAccounts(l1, settling, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, settling, { notify: false });
    if (options.missingOnEr) er.deleteAccount(settling[options.missingOnEr][0]!);

    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    expect(store.rooms.get(roomId.toString(10))?.status).toBe("ended");

    const ended = makeRoomAccounts(roomId, { ended: {} }, { seats: 2, ...final });
    if (options.cashOutSeat !== undefined) {
      l1.addTransaction("cashout", [ended.roomAddress], cashOutLogs(ended, 700, options.cashOutSeat));
    }
    await seedAccounts(l1, ended, { notify: false });
    await tracker.pollPendingSettlements();
    await tracker.stop();
    expect(store.rooms.get(roomId.toString(10))?.status).toBe("settled");
    return { ...harness, results: store.resultsForRoom(roomId) };
  }

  it("takes the L1 cash when the bell snapshot is stale", async () => {
    const { results, named } = await settle(
      140n,
      { players: { 0: { cash: new BN(90_000) } }, bases: { 1: { pedestals: [prize, null, null, null, null, null] } } },
      { players: { 0: { cash: new BN(250_000) } } },
      { cashOutSeat: 1 },
    );
    expect(named("er_l1_state_mismatch")).toHaveLength(1);
    expect(results.find((row) => row.baseIdx === 0)).toMatchObject({
      finalCashMilli: 250_000n,
      netWorthMilli: 250_000n,
    });
    // The creature that left L1 comes back from the cash-out record with the traits seen on the ER.
    expect(results.find((row) => row.baseIdx === 1)).toMatchObject({
      netWorthMilli: 540_000n,
      creaturesCashedOut: 1,
    });
  });

  it.each(["playerPdas", "basePdas"] as const)(
    "takes L1 when the bell snapshot has no entry from %s for a seat",
    async (missingOnEr) => {
      const { results, named } = await settle(
        141n,
        {},
        {
          players: { 0: { cash: new BN(330_000) } },
          bases: { 0: { pedestals: [prize, null, null, null, null, null] } },
        },
        { missingOnEr },
      );
      expect(named("er_bell_snapshot_incomplete")).toHaveLength(1);
      expect(results[0]).toMatchObject({
        baseIdx: 0,
        isBot: false,
        finalCashMilli: 330_000n,
        netWorthMilli: 750_000n,
      });
    },
  );

  it("counts a creature once when the bell snapshot still has it on its old base", async () => {
    const { results } = await settle(
      142n,
      { bases: { 0: { pedestals: [prize, null, null, null, null, null] } } },
      {},
      { cashOutSeat: 1 },
    );
    expect(results.map((row) => [row.baseIdx, row.netWorthMilli])).toEqual([
      [1, 540_000n],
      [0, 120_000n],
    ]);
  });
});

describe("RoomTracker undecodable rooms", () => {
  it("logs each one once, not on every cycle", async () => {
    const { l1, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 151n);
    const room = makeRoomAccounts(150n, { lobby: {} }, { seats: 2 });
    const truncated = (await encodeRoom(room.room)).subarray(0, 24);
    l1.setAccount(room.roomAddress, truncated, { notify: false });
    l1.setAccount(key(77), truncated, { notify: false });

    const tracker = createTracker();
    await tracker.start();
    await tracker.runDiscoveryCycle();
    await tracker.runDiscoveryCycle();
    const pubkeys = named("watcher_l1_room_decode_failed").map((entry) => entry.pubkey);
    expect(pubkeys.sort()).toEqual([room.roomAddress.toBase58(), key(77).toBase58()].sort());
    expect(named("watcher_room_task_error")).toEqual([]);
    await tracker.stop();
  });
});

describe("RoomTracker ER read errors", () => {
  it("logs an old layout on the ER once per room, and again when it comes back after a good read", async () => {
    const { l1, er, clock, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 8n);
    const room = makeRoomAccounts(7n, { running: {} }, { seats: 2, delegationComplete: true, endSlot: 90 });
    await seedAccounts(l1, room, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, room, { notify: false });
    const broken = (await encodeRoom(room.room)).subarray(0, 24);
    er.setAccount(room.roomAddress, broken);

    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    for (let i = 0; i < 4; i++) {
      clock.ms += 30_000;
      await tracker.runPeriodicResync();
      await tracker.pollLiveRooms();
    }
    expect(named("watcher_er_room_unreadable")).toMatchObject([{ roomId: "7" }]);
    // It never showed a round, so the finisher does not get to see it.
    expect(tracker.getUnfinishedRounds()).toEqual([]);

    er.setAccount(room.roomAddress, await encodeRoom(room.room));
    await tracker.pollLiveRooms();
    expect(tracker.getUnfinishedRounds()).toMatchObject([{ roomId: 7n }]);
    er.setAccount(room.roomAddress, broken);
    await tracker.pollLiveRooms();
    expect(named("watcher_er_room_unreadable")).toHaveLength(2);
    await tracker.stop();
  });

  it("logs an outage once when it starts and once when it ends", async () => {
    const { l1, er, metrics, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 9n);
    const room = makeRoomAccounts(8n, { running: {} }, { seats: 2, delegationComplete: true, endSlot: 6_000 });
    await seedAccounts(l1, room, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, room);
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();

    const read = vi.spyOn(er, "readAccounts").mockRejectedValue(RPC_429());
    for (let poll = 0; poll < 3; poll++) await tracker.pollLiveRooms();
    expect(metrics.getSnapshot().connections.er).toBe("disconnected");
    read.mockRestore();
    for (let poll = 0; poll < 3; poll++) await tracker.pollLiveRooms();
    expect(metrics.getSnapshot().connections.er).toBe("connected");
    expect(named("watcher_er_connection_state").map((entry) => entry.state)).toEqual([
      "connected",
      "disconnected",
      "connected",
    ]);
    await tracker.stop();
  });
});

describe("RoomTracker unfinished rounds", () => {
  it("lists started rounds until they end on L1, newest first, parked or not", async () => {
    const { l1, er, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 5n);
    const seed = async (roomId: bigint, state: RoomAccount["state"], endSlot: number) => {
      const room = makeRoomAccounts(roomId, state, { seats: 2, delegationComplete: true, endSlot });
      await seedAccounts(l1, room, { owner: DELEGATION_PROGRAM_ID, notify: false });
      await seedAccounts(er, room, { notify: false });
    };
    await seed(0n, { settling: {} }, 6_000);
    await seed(1n, { lobby: {} }, 0);
    await seed(2n, { running: {} }, 7_000);
    await seed(3n, { running: {} }, 130_000);
    // Back on L1, but nobody sent `finalize_room`.
    await seedAccounts(l1, makeRoomAccounts(4n, { settling: {} }, { seats: 2, endSlot: 8_000 }), {
      notify: false,
    });
    er.slot = 100_000;

    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    expect(named("watcher_room_parked").map((entry) => entry.roomId)).toEqual(["2", "0"]);
    expect(tracker.getUnfinishedRounds()).toMatchObject([
      { roomId: 4n, endSlot: 8_000n },
      { roomId: 3n, endSlot: 130_000n },
      { roomId: 2n, endSlot: 7_000n },
      { roomId: 0n, endSlot: 6_000n },
    ]);

    await seedAccounts(l1, makeRoomAccounts(2n, { ended: {} }, { seats: 2, endSlot: 7_000 }), {
      notify: false,
    });
    await tracker.runDiscoveryCycle();
    expect(tracker.getUnfinishedRounds().map(({ roomId }) => roomId)).toEqual([4n, 3n, 0n]);
    await tracker.stop();
  });
});

describe("RoomTracker bots seated by a guest's page", () => {
  const noFlags = { 0: { isBot: false }, 1: { isBot: false }, 2: { isBot: false }, 3: { isBot: false } };

  async function seedRoom(
    roomId: bigint,
    state: RoomAccount["state"],
    options: Parameters<typeof makeRoomAccounts>[2] = {},
  ) {
    const harness = makeControlledHarness();
    await setConfig(harness.l1, roomId + 1n);
    const bundle = makeRoomAccounts(roomId, state, { seats: 4, players: noFlags, ...options });
    const tracker = harness.createTracker();
    const botFlags = () =>
      Object.fromEntries(
        harness.store.resultsForRoom(roomId).map((row) => [row.baseIdx, row.isBot]),
      );
    return { ...harness, bundle, tracker, botFlags };
  }

  function seatPageBots(l1: FakeSolanaConnection, bundle: ReturnType<typeof makeRoomAccounts>) {
    for (const seat of [1, 2, 3]) addJoin(l1, bundle, seat, { payer: bundle.authorities[0]! });
  }

  it("counts one guest and three bots in an ended room", async () => {
    const { l1, store, bundle, tracker, botFlags } = await seedRoom(160n, { ended: {} });
    seatPageBots(l1, bundle);
    await seedAccounts(l1, bundle, { notify: false });
    await tracker.start();
    expect(store.rooms.get("160")).toMatchObject({ status: "settled", humans: 1, bots: 3 });
    expect(botFlags()).toEqual({ 0: false, 1: true, 2: true, 3: true });
    await tracker.stop();
  });

  it("counts guests who pay for their own join as humans", async () => {
    const { l1, store, bundle, tracker, botFlags } = await seedRoom(161n, { ended: {} });
    for (const seat of [2, 3]) addJoin(l1, bundle, seat, { payer: bundle.authorities[0]! });
    await seedAccounts(l1, bundle, { notify: false });
    await tracker.start();
    expect(store.rooms.get("161")).toMatchObject({ status: "settled", humans: 2, bots: 2 });
    expect(botFlags()).toEqual({ 0: false, 1: false, 2: true, 3: true });
    await tracker.stop();
  });

  it("does not take a payer without a seat in the room as a sign of a bot", async () => {
    const { l1, store, bundle, tracker } = await seedRoom(162n, { ended: {} });
    addJoin(l1, bundle, 1, { payer: key(90) });
    await seedAccounts(l1, bundle, { notify: false });
    await tracker.start();
    expect(store.rooms.get("162")).toMatchObject({ status: "settled", humans: 4, bots: 0 });
    await tracker.stop();
  });

  it("keeps on-chain bots as bots without reading their join", async () => {
    const { l1, store, bundle, tracker } = await seedRoom(163n, { ended: {} }, {
      players: { ...noFlags, 3: { isBot: true } },
    });
    await seedAccounts(l1, bundle, { notify: false });
    const list = vi.spyOn(l1, "getSignaturesForAddress");
    await tracker.start();
    expect(store.rooms.get("163")).toMatchObject({ status: "settled", humans: 3, bots: 1 });
    expect(list.mock.calls.some(([address]) => address.equals(bundle.playerPdas[3]!))).toBe(false);
    await tracker.stop();
  });

  it("finds a version 1 join behind more than one page of later transactions", async () => {
    const { l1, store, bundle, tracker } = await seedRoom(164n, { ended: {} });
    addJoin(l1, bundle, 1, { payer: bundle.authorities[0]!, version: 1 });
    for (let i = 0; i < 1_050; i++) l1.addTransaction(`later-${i}`, [bundle.playerPdas[1]!], []);
    await seedAccounts(l1, bundle, { notify: false });
    await tracker.start();
    expect(store.rooms.get("164")).toMatchObject({ status: "settled", humans: 3, bots: 1 });
    await tracker.stop();
  });

  it("skips older transactions that are not this seat's join", async () => {
    const { l1, store, bundle, tracker } = await seedRoom(165n, { ended: {} });
    const player = bundle.playerPdas[1]!;
    // Someone who holds seat 0 names the account, fails to join, and joins another room.
    l1.addTransaction("transfer", [player], [], {
      message: { accountKeys: [bundle.authorities[0]!.toBase58()], instructions: [] },
    });
    l1.addTransaction("failed", [player], [], { err: { InstructionError: [0, "Custom"] } });
    const other = { ...bundle, roomAddress: key(91) };
    addJoin(l1, other, 1, { payer: bundle.authorities[0]!, room: key(91) });
    await seedAccounts(l1, bundle, { notify: false });
    await tracker.start();
    expect(store.rooms.get("165")).toMatchObject({ status: "settled", humans: 4, bots: 0 });
    await tracker.stop();
  });

  it("delays settlement after a 429 on the join read", async () => {
    const { l1, store, clock, bundle, tracker, botFlags } = await seedRoom(166n, { ended: {} });
    seatPageBots(l1, bundle);
    await seedAccounts(l1, bundle, { notify: false });
    const original = l1.getSignaturesForAddress.bind(l1);
    let failures = 0;
    const list = vi
      .spyOn(l1, "getSignaturesForAddress")
      .mockImplementation(async (address, options) => {
        if (address.equals(bundle.playerPdas[2]!) && failures++ === 0) throw RPC_429();
        return original(address, options);
      });
    await tracker.start();
    expect(store.rooms.get("166")?.status).toBe("ended");

    list.mockClear();
    clock.ms += 2_000;
    await tracker.pollPendingSettlements();
    expect(store.rooms.get("166")).toMatchObject({ status: "settled", humans: 1, bots: 3 });
    expect(botFlags()).toEqual({ 0: false, 1: true, 2: true, 3: true });
    // The seats that were already known are not read again.
    const players = list.mock.calls.filter(([address]) => !address.equals(bundle.roomAddress));
    expect(players.map(([address]) => address)).toEqual([bundle.playerPdas[2]!]);
    await tracker.stop();
  });

  it("keeps the on-chain flag and says so when a join is never found", async () => {
    const { l1, store, named, clock, bundle, tracker } = await seedRoom(167n, { ended: {} });
    await seedAccounts(l1, bundle, { notify: false });
    const original = l1.getSignaturesForAddress.bind(l1);
    vi.spyOn(l1, "getSignaturesForAddress").mockImplementation(async (address, options) =>
      address.equals(bundle.playerPdas[1]!) ? [] : original(address, options),
    );
    await tracker.start();
    for (let attempt = 2; attempt <= 10; attempt++) {
      expect(store.rooms.get("167")?.status).toBe("ended");
      clock.ms += 30_000;
      await tracker.pollPendingSettlements();
    }
    expect(store.rooms.get("167")).toMatchObject({ status: "settled", humans: 4, bots: 0 });
    expect(named("settled_with_incomplete_history")).toHaveLength(1);
    expect(named("seat_bot_status_unknown")).toEqual([
      expect.objectContaining({ players: [bundle.authorities[1]!.toBase58()] }),
    ]);
    await tracker.stop();
  });

  it("corrects the lobby counts on the next cycle", async () => {
    const { l1, store, bundle, tracker } = await seedRoom(168n, { lobby: {} });
    seatPageBots(l1, bundle);
    await seedAccounts(l1, bundle, { notify: false });
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    await tracker.runDiscoveryCycle();
    expect(store.rooms.get("168")).toMatchObject({ status: "lobby", humans: 1, bots: 3 });
    await tracker.stop();
  });

  it.each(["running", "settling"] as const)(
    "saves a %s room at once and corrects it when the joins are read",
    async (state) => {
      const { l1, er, store, bundle, tracker, botFlags } = await seedRoom(
        169n,
        { [state]: {} } as unknown as RoomAccount["state"],
        { delegationComplete: true },
      );
      seatPageBots(l1, bundle);
      await seedAccounts(l1, bundle, { owner: DELEGATION_PROGRAM_ID, notify: false });
      await seedAccounts(er, bundle, { notify: false });
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      const original = l1.getSignaturesForAddress.bind(l1);
      vi.spyOn(l1, "getSignaturesForAddress").mockImplementation(async (address, options) => {
        await held;
        return original(address, options);
      });

      await tracker.start();
      await tracker.pollLiveRooms();
      await flushMicrotasks();
      expect(store.rooms.get("169")).toMatchObject({ humans: 4, bots: 0 });

      release();
      await flushMicrotasks();
      expect(store.rooms.get("169")).toMatchObject({ humans: 1, bots: 3 });
      if (state === "settling") {
        expect(botFlags()).toEqual({ 0: false, 1: true, 2: true, 3: true });
      }
      await tracker.stop();
    },
  );
});

describe("RoomTracker room limit", () => {
  const MINUTE = 60_000;

  /** A delegated room on the ER whose round ended at `endSlot`. The ER is at slot 100_000. */
  async function seedDelegated(
    { l1, er }: Pick<ReturnType<typeof makeHarness>, "l1" | "er">,
    roomId: bigint,
    endSlot: number,
    state: RoomAccount["state"] = { running: {} },
  ) {
    const bundle = makeRoomAccounts(roomId, state, {
      seats: 2,
      delegationComplete: true,
      startSlot: 100,
      endSlot,
    });
    await seedAccounts(l1, bundle, { owner: DELEGATION_PROGRAM_ID, notify: false });
    await seedAccounts(er, bundle, { notify: false });
    er.slot = 100_000;
    return bundle;
  }

  it("follows a new room at once beside 40 abandoned ones and still visits them all", async () => {
    const harness = makeControlledHarness();
    const { l1, er, store, clock, named, createTracker } = harness;
    for (let id = 0n; id < 40n; id++) {
      await seedDelegated(harness, id, 6_100);
      store.rooms.set(id.toString(10), storedRoom(id, "running"));
    }
    await seedDelegated(harness, 40n, 130_000);
    await setConfig(l1, 41n);

    const read = vi.spyOn(l1, "getMultipleAccountsInfo");
    const visited = () =>
      new Set(read.mock.calls.flatMap(([addresses]) => addresses).map(String)).size;
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    expect(store.rooms.get("40")?.status).toBe("running");
    expect(visited()).toBe(25);

    await tracker.runDiscoveryCycle();
    await tracker.pollLiveRooms();
    expect(visited()).toBe(41);

    // The abandoned rooms are parked: still running in the database, and not read on the ER.
    expect(named("watcher_room_parked")).toHaveLength(40);
    expect(named("watcher_room_parked")[0]).toMatchObject({ reason: "overdue" });
    expect([...store.rooms.values()].every((room) => room.status === "running")).toBe(true);
    const readOnEr = vi.spyOn(er, "readAccounts");
    await tracker.pollLiveRooms();
    expect(readOnEr.mock.calls.map(([keys]) => keys.length)).toEqual([5]); // only room 40

    // They stay out of the way until ten minutes later, when each one gets its turn again.
    read.mockClear();
    await tracker.runDiscoveryCycle();
    expect(visited()).toBe(1);
    clock.ms += 10 * MINUTE;
    await tracker.runDiscoveryCycle();
    expect(visited()).toBe(25);
    await tracker.runDiscoveryCycle();
    expect(visited()).toBe(41);
    await tracker.stop();
  });

  it("gives every room a turn while more rooms are live than fit in a cycle", async () => {
    const harness = makeControlledHarness();
    const { l1, store, createTracker } = harness;
    for (let id = 0n; id < 40n; id++) await seedDelegated(harness, id, 130_000);
    await setConfig(l1, 40n);
    const tracker = createTracker();
    await tracker.start();
    await tracker.runDiscoveryCycle();
    await tracker.pollLiveRooms();
    expect(store.rooms.size).toBe(40);

    // A new room comes first, and the settle poll reaches all the others over a few rounds.
    await seedDelegated(harness, 40n, 130_000);
    await setConfig(l1, 41n);
    await tracker.runDiscoveryCycle();
    await tracker.pollLiveRooms();
    expect(store.rooms.get("40")?.status).toBe("running");

    const read = vi.spyOn(l1, "getMultipleAccountsInfo");
    for (let poll = 0; poll < 5; poll++) await tracker.pollPendingSettlements();
    expect(new Set(read.mock.calls.flatMap(([keys]) => keys).map(String)).size).toBe(41);
    await tracker.stop();
  });

  it("settles a parked room as soon as it comes back to L1", async () => {
    const harness = makeControlledHarness();
    const { l1, store, named, createTracker } = harness;
    await setConfig(l1, 1n);
    await seedDelegated(harness, 0n, 6_100, { settling: {} });
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    expect(store.rooms.get("0")?.status).toBe("ended");
    expect(named("watcher_room_parked")).toHaveLength(1);

    const ended = makeRoomAccounts(0n, { ended: {} }, { seats: 2, startSlot: 100, endSlot: 6_100 });
    await seedAccounts(l1, ended, { notify: false });
    await tracker.runDiscoveryCycle();
    expect(store.rooms.get("0")?.status).toBe("settled");
    await tracker.stop();
  });

  it("parks a lobby after 30 quiet minutes and closes it once it is gone", async () => {
    const { l1, store, clock, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 1n);
    const lobby = makeRoomAccounts(0n, { lobby: {} }, { seats: 2 });
    await seedAccounts(l1, lobby, { notify: false });
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    clock.ms += 29 * MINUTE;
    await tracker.pollPendingSettlements();
    expect(named("watcher_room_parked")).toEqual([]);
    clock.ms += MINUTE;
    await tracker.pollPendingSettlements();
    expect(named("watcher_room_parked")).toHaveLength(1);
    expect(store.rooms.get("0")?.status).toBe("lobby");

    l1.deleteAccount(lobby.roomAddress);
    clock.ms += 10 * MINUTE;
    for (let poll = 0; poll < 3; poll++) {
      await tracker.pollPendingSettlements();
      clock.ms += 15_000;
    }
    expect(store.rooms.get("0")?.status).toBe("settled");
    await tracker.stop();
  });

  it("follows a parked lobby again when somebody joins", async () => {
    const { l1, store, clock, named, createTracker } = makeControlledHarness();
    await setConfig(l1, 1n);
    await seedAccounts(l1, makeRoomAccounts(0n, { lobby: {} }, { seats: 2 }), { notify: false });
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    clock.ms += 30 * MINUTE;
    await tracker.pollPendingSettlements();
    expect(named("watcher_room_parked")).toHaveLength(1);

    await seedAccounts(l1, makeRoomAccounts(0n, { lobby: {} }, { seats: 3 }), { notify: true });
    await flushMicrotasks();
    expect(named("watcher_room_unparked")).toHaveLength(1);
    expect(store.rooms.get("0")).toMatchObject({ status: "lobby", humans: 1, bots: 2 });
    await tracker.stop();
  });

  it("does not park a round that is being played", async () => {
    const harness = makeControlledHarness();
    const { l1, er, clock, named, createTracker } = harness;
    await setConfig(l1, 1n);
    const round = await seedDelegated(harness, 0n, 130_000);
    const tracker = createTracker();
    await tracker.start();
    await tracker.pollLiveRooms();
    await flushMicrotasks();
    for (let step = 0; step < 4; step++) {
      clock.ms += 20 * MINUTE;
      const moved = { ...round.players[0]!, x: 100 + step };
      er.setAccount(round.playerPdas[0]!, await encodePlayerState(moved));
      await tracker.pollLiveRooms();
      await tracker.pollPendingSettlements();
    }
    expect(named("watcher_room_parked")).toEqual([]);
    await tracker.stop();
  });
});
