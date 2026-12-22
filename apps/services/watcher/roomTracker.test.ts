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
import { createHealthServer, WatcherMetrics } from "./health.js";
import { createJsonLogger } from "./logger.js";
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
}

/**
 * In-memory fake Solana RPC + WebSocket connection matching the `@solana/web3.js` v1.98
 * surface used by `sdk` (`subscribeRoom`, `fetchRoomSnapshot`, `fetchConfig`) and `RoomTracker`.
 */
class FakeSolanaConnection {
  readonly _rpcWebSocket = new EventEmitter();
  slot = 100;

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
    options: { err?: unknown; emitLogs?: boolean } = {},
  ): void {
    const slot = ++this.slot;
    const addrSet = new Set(addresses.map((a) => a.toBase58()));
    this.txs.unshift({
      signature,
      slot,
      err: options.err ?? null,
      logs,
      addresses: addrSet,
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

  async getSignaturesForAddress(address: SdkPublicKey, options?: { limit?: number }) {
    const addrStr = address.toBase58();
    const limit = options?.limit ?? 100;
    return this.txs
      .filter((tx) => tx.addresses.has(addrStr))
      .slice(0, limit)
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
      meta: {
        err: tx.err,
        logMessages: tx.logs,
      },
    };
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

async function seedAccounts(
  conn: FakeSolanaConnection,
  bundle: ReturnType<typeof makeRoomAccounts>,
  options: { owner?: SdkPublicKey; notify?: boolean; slot?: number } = {},
) {
  for (let i = 0; i < bundle.authorities.length; i++) {
    conn.setAccount(bundle.playerPdas[i]!, await encodePlayerState(bundle.players[i]!), options);
    conn.setAccount(bundle.basePdas[i]!, await encodeBase(bundle.bases[i]!), options);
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
    await seedAccounts(er, runningEr, { notify: false });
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
    await flushMicrotasks();

    // 4. Emit a CreatureStolen event via ER logs (seat 2 steals creature #500 from seat 0, committed=true).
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
    er.addTransaction(stealSig, [runningEr.roomAddress], stealLogs);
    // Duplicate delivery of the exact same ER log must be deduplicated!
    er.addTransaction(stealSig, [runningEr.roomAddress], stealLogs);
    await flushMicrotasks();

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
          2: { pedestals: [stolenCreature, null, null, null, null, null] },
        },
      },
    );
    await seedAccounts(er, settlingEr, { slot: 7_000 });
    await flushMicrotasks();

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
    const { l1, connections, store, metrics, logger } = makeHarness();
    const roomId = 30n;
    await setConfig(l1, 31n);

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
    await flushMicrotasks();
    expect(store.rooms.get("30")?.status).toBe("lobby");

    // Simulate `abort_room` + `finalize_room` closing the Room account on L1.
    l1.deleteAccount(lobby.roomAddress);
    await tracker.runDiscoveryCycle();
    await flushMicrotasks();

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
      [runningEr.roomAddress],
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
    await flushMicrotasks();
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

  it("handles WebSocket drop, reconnect resync + ER log backfill, and ignores duplicate or out-of-order updates", async () => {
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
    await flushMicrotasks();
    expect(store.rooms.get("50")?.status).toBe("running");

    // Simulate WebSocket drop: emit close, add a missed steal tx on ER while offline, then reopen!
    er.emitWsClose();
    expect(metrics.getSnapshot().connections.er).toBe("disconnected");

    const missedCreature = testCreature(550, { species: 3, rarity: 1, mutation: 0 }); // 84_000
    const missedSig = "5MissedStealSig1111111111111111111111111111111111111111111111111";
    er.addTransaction(
      missedSig,
      [runningEr.roomAddress],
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

    // Reconnect WS -> triggers resync + ER log backfill
    er.emitWsOpen();
    await flushMicrotasks();
    expect(metrics.getSnapshot().connections.er).toBe("connected");

    // Send an out-of-order older slot update (slot 150 < 300) with older Lobby state -> must NOT regress!
    const staleLobbyRoom: RoomAccount = { ...runningEr.room, state: { lobby: {} } };
    er.setAccount(runningEr.roomAddress, await encodeRoom(staleLobbyRoom), { slot: 150 });
    await flushMicrotasks();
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
    await flushMicrotasks();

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
