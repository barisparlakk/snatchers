import {
  DELEGATION_PROGRAM_ID,
  SNATCHERS_PROGRAM_ID,
  decodePlayerState,
  decodeRoom,
  fetchConfig,
  fetchRoomSnapshot,
  findRoomPda,
  getCarryKindName,
  getOccupiedSeats,
  getRoomStateName,
  isSeatOccupied,
  subscribeRoom,
  type ConnectionManager,
  type CreatureRec,
  type CreatureStolenEvent,
  type RoomAccount,
  type RoomSnapshot,
  type RoomSubscription,
} from "sdk";
import {
  DEFAULT_DISCOVERY_POLL_MS,
  DEFAULT_MAX_ROOMS_PER_CYCLE,
  DEFAULT_RESYNC_INTERVAL_MS,
  DEFAULT_SETTLE_POLL_MS,
  type SdkPublicKey,
} from "./config.js";
import {
  ROOM_DISCRIMINATOR_B58,
  creatureTraitsFromAttributes,
  decodeCoreAssetAttributes,
  isL1CommitOrFinalizeLog,
  parseCreatureCashedOut,
  parseStealEvents,
  type CreatureCashedOutEvent,
} from "./events.js";
import type { UnfinishedRound } from "./finisher.js";
import type { WatcherMetrics } from "./health.js";
import { findJoinFeePayer } from "./joins.js";
import { formatError, jsonLogger, type Logger } from "./logger.js";
import {
  compareErAndL1Snapshots,
  computeRoundResults,
  countHumansAndBots,
  creatureBankValueMilli,
  type CashedOutCreatureRecord,
  type DbRoomStatus,
  type PlayerResultWriteInput,
  type PlayerStealStats,
  type RoomWriteInput,
} from "./results.js";
import type { StoredRoomRecord, UpsertRoomResult, WatcherStore } from "./store.js";
import { readTransactionLogs, type TransactionLogs } from "./transactionLogs.js";

const MAX_SIGNATURES_PER_BACKFILL = 100;
const MAX_COMMIT_SIGNATURES = 50;
export const DEFAULT_ABORT_MIN_OBSERVATIONS = 3;
export const DEFAULT_ABORT_MIN_ELAPSED_MS = 30_000;
export const DEFAULT_MAX_SETTLEMENT_ATTEMPTS = 10;
export const DEFAULT_SETTLEMENT_RETRY_BASE_MS = 2_000;
const MAX_SETTLEMENT_RETRY_BACKOFF_MS = 30_000;
const JOIN_LOOKUP_RETRY_MS = 30_000;
/** After this many failed lookups a room may be parked with seats that are still unknown. */
const MAX_JOIN_LOOKUPS_BEFORE_PARKING = 5;
/** A room without any change for this long is parked. */
export const DEFAULT_PARK_IDLE_MS = 30 * 60_000;
/** A round that is still not settled this long after its end slot is parked. */
export const DEFAULT_PARK_OVERDUE_MS = 10 * 60_000;
/** How often a parked room, or a room id without an account, is looked at. */
export const DEFAULT_PARKED_CHECK_MS = 10 * 60_000;

export interface RoomTrackerOptions {
  readonly connections: ConnectionManager;
  readonly store: WatcherStore;
  readonly metrics?: WatcherMetrics;
  readonly logger?: Logger;
  readonly programId?: SdkPublicKey;
  readonly delegationProgramId?: SdkPublicKey;
  readonly discoveryPollMs?: number;
  readonly settlePollMs?: number;
  readonly resyncIntervalMs?: number;
  readonly maxRoomsPerCycle?: number;
  readonly abortMinObservations?: number;
  readonly abortMinElapsedMs?: number;
  readonly maxSettlementAttempts?: number;
  readonly settlementRetryBaseMs?: number;
  readonly parkIdleMs?: number;
  readonly parkOverdueMs?: number;
  readonly parkedCheckMs?: number;
  readonly now?: () => number;
  /** Disable background timers (useful in deterministic unit tests). */
  readonly enableTimers?: boolean;
}

interface StealRecord {
  readonly signature: string;
  readonly eventIndex: number;
  readonly thief: string;
  readonly victim: string;
  readonly creatureId: bigint;
  readonly committed: boolean;
}

interface TrackedRoom {
  readonly roomId: bigint;
  readonly roomAddress: SdkPublicKey;
  readonly roomPda: string;
  startedAt: string | null;
  endedAt: string | null;
  lastDbStatus: DbRoomStatus;
  maxPlayers: number;
  humans: number;
  bots: number;
  startSlot: bigint | null;
  endSlot: bigint | null;
  commitSignatures: Set<string>;

  // Live ER tracking state
  erSubscription: RoomSubscription | null;
  erLogListenerId: number | null;
  erLogConnection: ConnectionManager["er"] | null;
  erChangeUnsubscribe: (() => void) | null;
  lastAppliedSlot: number;
  lastErSnapshot: RoomSnapshot | null;
  lastErActivityMs: number;
  bellSnapshot: RoomSnapshot | null;
  sawLiveEr: boolean;
  needsErLogBackfill: boolean;

  // Persistence & lifecycle guards
  lastSavedRoomFingerprint: string | null;
  lastSavedEndedFingerprint: string | null;
  /** The room was seen as `lobby` on chain or in the database. An unseen state is not a lobby. */
  sawLobby: boolean;
  everAdvancedPastLobby: boolean;
  absentCount: number;
  firstAbsentAtMs: number | null;
  settlementAttempts: number;
  nextSettlementAttemptAtMs: number;

  /** Fee payer of each seat's `join_room` transaction by seat authority. It never changes. */
  readonly joinPayers: Map<string, string>;
  joinLookupRunning: boolean;
  failedJoinLookups: number;
  nextJoinLookupAtMs: number;

  /** A parked room has no ER subscription and is checked rarely until it changes. */
  parked: boolean;
  /** L1 has the final state, so only reads and database writes are left. Never parked. */
  endedOnL1: boolean;
  lastChangeAtMs: number;
  /** Last lifecycle state seen on each layer. The two can differ while a room moves between them. */
  readonly lifecycleKeys: { l1: string | null; er: string | null };
  /** Timing of the round once it started, from any layer. */
  round: { readonly endSlot: bigint; readonly msPerSlot: number } | null;
  /** ER subscription errors logged since the last good snapshot. */
  readonly loggedErErrors: Set<string>;
  /** The last database write did not go through. */
  saveFailed: boolean;

  // Event & state-derived stats
  readonly creatureRegistry: Map<bigint, CreatureRec>;
  readonly seenStealKeys: Set<string>;
  readonly stealRecords: StealRecord[];
  readonly seenTagKeys: Set<string>;
  readonly tagsByPlayer: Map<string, number>;
  tagsIncomplete: boolean;
  tagsWarningLogged: boolean;
  readonly unknownStealCreaturesLogged: Set<bigint>;
  readonly seenErSignatures: Set<string>;
  readonly seenL1Signatures: Set<string>;
  /** Room transaction that ends the history scan: everything older is lobby setup. */
  l1HistoryFloorSignature: string | null;
  readonly seenCashOutKeys: Set<string>;
  readonly cashOutEvents: Map<string, CreatureCashedOutEvent>;
  /** Traits read from Core assets by asset address, kept across settlement attempts. */
  readonly recoveredTraits: Map<string, NonNullable<CashedOutCreatureRecord["traits"]>>;
}

function bnToBigInt(value: { toString(base?: number): string }): bigint {
  return BigInt(value.toString(10));
}

function roomWriteFingerprint(room: RoomWriteInput): string {
  return JSON.stringify({
    id: room.id.toString(10),
    roomPda: room.roomPda,
    status: room.status,
    maxPlayers: room.maxPlayers,
    humans: room.humans,
    bots: room.bots,
    startedAt: room.startedAt,
    endedAt: room.endedAt,
    winner: room.winner,
    startSlot: room.startSlot === null ? null : room.startSlot.toString(10),
    endSlot: room.endSlot === null ? null : room.endSlot.toString(10),
    commitSignatures: [...new Set(room.commitSignatures)],
  });
}

function resultsWriteFingerprint(results: readonly PlayerResultWriteInput[]): string {
  return JSON.stringify(
    results.map((r) => ({
      roomId: r.roomId.toString(10),
      playerPubkey: r.playerPubkey,
      displayName: r.displayName,
      baseIdx: r.baseIdx,
      isBot: r.isBot,
      rank: r.rank,
      netWorthMilli: r.netWorthMilli.toString(10),
      finalCashMilli: r.finalCashMilli.toString(10),
      steals: r.steals,
      stolenFrom: r.stolenFrom,
      tags: r.tags,
      biggestStealValueMilli: r.biggestStealValueMilli.toString(10),
      creaturesCashedOut: r.creaturesCashedOut,
      cashedOutAssets: [...new Set(r.cashedOutAssets)],
      mvpCreature: r.mvpCreature,
    })),
  );
}

/** Changes when a room moves through its lifecycle, but not when somebody just plays in it. */
function getLifecycleKey(room: RoomAccount): string {
  return [
    getRoomStateName(room.state),
    room.delegationComplete,
    room.delegatedPlayers,
    room.delegatedBases,
    room.startSlot.toString(10),
    ...room.players.map((player) => player.toBase58()),
  ].join(":");
}

/** Seats that the program itself marks as bots. */
function getOnchainBotSeats(snapshot: RoomSnapshot): Set<number> {
  const seats = new Set<number>();
  for (const [seat, player] of snapshot.players) if (player.state.isBot) seats.add(seat);
  return seats;
}

/** True when every occupied seat has both its `PlayerState` and its `Base`. */
function isSnapshotCompleteForRoom(snapshot: RoomSnapshot): boolean {
  if (!snapshot.room) return false;
  for (let seat = 0; seat < snapshot.room.players.length; seat++) {
    const authority = snapshot.room.players[seat];
    if (!authority || !isSeatOccupied(authority)) continue;
    if (!snapshot.players.has(seat) || !snapshot.bases.has(seat)) {
      return false;
    }
  }
  return true;
}

function mapOnchainStateToDbStatus(state: ReturnType<typeof getRoomStateName>): DbRoomStatus {
  switch (state) {
    case "lobby":
      return "lobby";
    case "running":
      return "running";
    case "settling":
      return "ended";
    case "ended":
    case "settled":
      return "settled";
  }
}

/**
 * Discovers onchain Snatchers rooms on L1, follows active rooms on the MagicBlock ER,
 * derives steal/tag/cash-out telemetry without guessing, and writes monotonic room and
 * result records to Supabase.
 */
export class RoomTracker {
  private readonly connections: ConnectionManager;
  private readonly store: WatcherStore;
  private readonly metrics: WatcherMetrics | undefined;
  private readonly logger: Logger;
  private readonly programId: SdkPublicKey;
  private readonly delegationProgramId: SdkPublicKey;
  private readonly discoveryPollMs: number;
  private readonly settlePollMs: number;
  private readonly resyncIntervalMs: number;
  private readonly maxRoomsPerCycle: number;
  private readonly abortMinObservations: number;
  private readonly abortMinElapsedMs: number;
  private readonly maxSettlementAttempts: number;
  private readonly settlementRetryBaseMs: number;
  private readonly parkIdleMs: number;
  private readonly parkOverdueMs: number;
  private readonly parkedCheckMs: number;
  private readonly now: () => number;
  private readonly enableTimers: boolean;

  private readonly trackedRooms = new Map<bigint, TrackedRoom>();
  private readonly settledRoomIds = new Set<bigint>();
  private readonly openDbRooms = new Map<bigint, StoredRoomRecord>();
  private readonly loggedDecodeFailures = new Set<string>();
  /** When each open room was last looked at, and in which order. */
  private readonly visits = new Map<bigint, { order: number; atMs: number }>();
  private visitCount = 0;
  private readonly roomQueues = new Map<bigint, Promise<void>>();
  private readonly inFlight = new Set<Promise<void>>();

  private l1ProgramSubId: number | null = null;
  private discoveryTimer: ReturnType<typeof setInterval> | null = null;
  private settleTimer: ReturnType<typeof setInterval> | null = null;
  private resyncTimer: ReturnType<typeof setInterval> | null = null;
  private knownNextRoomId = 0n;
  private started = false;
  private stopping = false;
  private discoveryInProgress = false;
  private settlePollInProgress = false;

  constructor(options: RoomTrackerOptions) {
    this.connections = options.connections;
    this.store = options.store;
    this.metrics = options.metrics;
    this.logger = options.logger ?? jsonLogger;
    this.programId = options.programId ?? SNATCHERS_PROGRAM_ID;
    this.delegationProgramId = options.delegationProgramId ?? DELEGATION_PROGRAM_ID;
    this.discoveryPollMs = options.discoveryPollMs ?? DEFAULT_DISCOVERY_POLL_MS;
    this.settlePollMs = options.settlePollMs ?? DEFAULT_SETTLE_POLL_MS;
    this.resyncIntervalMs = options.resyncIntervalMs ?? DEFAULT_RESYNC_INTERVAL_MS;
    this.maxRoomsPerCycle = options.maxRoomsPerCycle ?? DEFAULT_MAX_ROOMS_PER_CYCLE;
    this.abortMinObservations = options.abortMinObservations ?? DEFAULT_ABORT_MIN_OBSERVATIONS;
    this.abortMinElapsedMs = options.abortMinElapsedMs ?? DEFAULT_ABORT_MIN_ELAPSED_MS;
    this.maxSettlementAttempts = options.maxSettlementAttempts ?? DEFAULT_MAX_SETTLEMENT_ATTEMPTS;
    this.settlementRetryBaseMs = options.settlementRetryBaseMs ?? DEFAULT_SETTLEMENT_RETRY_BASE_MS;
    this.parkIdleMs = options.parkIdleMs ?? DEFAULT_PARK_IDLE_MS;
    this.parkOverdueMs = options.parkOverdueMs ?? DEFAULT_PARK_OVERDUE_MS;
    this.parkedCheckMs = options.parkedCheckMs ?? DEFAULT_PARKED_CHECK_MS;
    this.now = options.now ?? (() => Date.now());
    this.enableTimers = options.enableTimers ?? true;
  }

  getTrackedRoomIds(): bigint[] {
    return [...this.trackedRooms.keys()];
  }

  getSettledRoomIds(): bigint[] {
    return [...this.settledRoomIds];
  }

  /** Started rounds that have not ended on L1, parked ones included, newest first. */
  getUnfinishedRounds(): UnfinishedRound[] {
    return [...this.trackedRooms.values()]
      .flatMap(({ roomId, roomAddress, round, endedOnL1 }) =>
        round && !endedOnL1 ? [{ roomId, roomAddress, ...round }] : [],
      )
      .sort((a, b) => (a.roomId > b.roomId ? -1 : 1));
  }

  /**
   * Loads existing rooms from the database, attaches L1 discovery subscriptions,
   * runs an initial discovery pass, and starts periodic poll/resync timers.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.stopping = false;

    // 1. Rebuild state from DB so restarts resume open rooms and skip settled ones.
    try {
      const existing = await this.store.loadRoomsIndex();
      for (const row of existing) {
        if (row.status === "settled") {
          this.settledRoomIds.add(row.id);
        } else {
          this.openDbRooms.set(row.id, row);
        }
      }
      this.syncMetrics();
      this.logger.info({
        event: "watcher_db_index_loaded",
        settledCount: this.settledRoomIds.size,
        openCount: this.openDbRooms.size,
      });
    } catch (err) {
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_db_index_load_failed",
        error: formatError(err),
      });
    }

    // 2. Subscribe to L1 Room account changes by Anchor discriminator.
    this.attachL1ProgramSubscription();

    // 3. Run initial discovery pass.
    await this.runDiscoveryCycle();

    // 4. Start periodic timers unless disabled by tests.
    if (this.enableTimers && !this.stopping) {
      this.discoveryTimer = setInterval(() => {
        void this.trackWork(this.runDiscoveryCycle());
      }, this.discoveryPollMs);

      this.settleTimer = setInterval(() => {
        void this.trackWork(this.pollPendingSettlements());
      }, this.settlePollMs);

      this.resyncTimer = setInterval(() => {
        void this.trackWork(this.runPeriodicResync());
      }, this.resyncIntervalMs);
    }
  }

  /**
   * Stops timers, unsubscribes all L1 and ER listeners, and drains in-flight work.
   */
  async stop(): Promise<void> {
    if (this.stopping) {
      await Promise.allSettled([...this.inFlight]);
      return;
    }
    this.stopping = true;
    this.metrics?.markStopping();

    if (this.discoveryTimer) {
      clearInterval(this.discoveryTimer);
      this.discoveryTimer = null;
    }
    if (this.settleTimer) {
      clearInterval(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.resyncTimer) {
      clearInterval(this.resyncTimer);
      this.resyncTimer = null;
    }

    if (this.l1ProgramSubId !== null) {
      const subId = this.l1ProgramSubId;
      this.l1ProgramSubId = null;
      await Promise.resolve(this.connections.l1.removeProgramAccountChangeListener(subId)).catch(
        () => undefined,
      );
    }

    // Detach all ER subscriptions and log listeners.
    const teardowns = [...this.trackedRooms.values()].map((tracked) =>
      this.detachErTracking(tracked),
    );
    await Promise.allSettled(teardowns);

    // Drain any in-flight DB writes or reconciliation tasks.
    await Promise.allSettled([...this.inFlight]);
    await Promise.allSettled([...this.roomQueues.values()]);
    this.syncMetrics();
  }

  /** Exposed for tests and manual triggers: runs one bounded L1 discovery & reconcile pass. */
  async runDiscoveryCycle(): Promise<void> {
    if (this.stopping || this.discoveryInProgress) return;
    this.discoveryInProgress = true;

    try {
      const l1Rooms = await this.connections.withL1Fallback((conn) =>
        conn.getProgramAccounts(this.programId, {
          commitment: this.connections.commitment,
          filters: [{ memcmp: { offset: 0, bytes: ROOM_DISCRIMINATOR_B58 } }],
        }),
      );
      this.metrics?.recordChainRead();
      this.metrics?.setL1ConnectionState("connected");

      const l1ById = new Map<bigint, { roomAddress: SdkPublicKey; room: RoomAccount }>();
      const changedIds = new Set<bigint>();
      for (const entry of l1Rooms) {
        try {
          const room = decodeRoom(entry.account.data);
          const roomId = bnToBigInt(room.id);
          if (this.settledRoomIds.has(roomId)) continue;
          l1ById.set(roomId, { roomAddress: entry.pubkey, room });
          const tracked = this.trackedRooms.get(roomId);
          if (tracked && tracked.lifecycleKeys.l1 !== getLifecycleKey(room)) changedIds.add(roomId);
        } catch (err) {
          this.logDecodeFailureOnce("watcher_l1_room_decode_failed", entry.pubkey, err);
        }
      }

      const config = await this.connections
        .withL1Fallback((conn) =>
          fetchConfig(conn, {
            commitment: this.connections.commitment,
            programId: this.programId,
          }),
        )
        .catch(() => null);
      if (config) this.knownNextRoomId = bnToBigInt(config.nextRoomId);

      // Every id counts, so a room created and delegated while the watcher was down is found too.
      const openIds = new Set<bigint>([
        ...l1ById.keys(),
        ...this.openDbRooms.keys(),
        ...this.trackedRooms.keys(),
      ]);
      for (let id = 0n; id < this.knownNextRoomId; id++) openIds.add(id);

      const selected = this.selectRooms(openIds, changedIds);
      // Rooms that are not on L1 come first: they can be live on the ER, and attaching to them is
      // quick, while settling an L1 room takes many reads.
      const notOnL1 = selected.filter((id) => !l1ById.has(id));
      if (notOnL1.length > 0) await this.reconcileDelegatedOrClosedRooms(notOnL1);

      for (const roomId of selected) {
        const listed = l1ById.get(roomId);
        if (this.stopping) break;
        if (!listed) continue;
        await this.enqueueRoomWork(roomId, () =>
          this.handleL1RoomUpdate(roomId, listed.roomAddress, listed.room),
        );
      }
    } catch (err) {
      this.metrics?.setL1ConnectionState("disconnected");
      this.logger.warn({
        event: "watcher_discovery_cycle_failed",
        error: formatError(err),
      });
    } finally {
      this.discoveryInProgress = false;
      this.syncMetrics();
    }
  }

  /**
   * Picks the rooms for one cycle. Three fifths go to rooms never looked at or changed, one fifth to
   * live rooms, both newest first, and one fifth to the rooms that have waited longest. Unused
   * places are filled in the same order, so no group can starve another. Parked rooms and ids
   * without an account take part only once per `parkedCheckMs`, unless they changed.
   */
  private selectRooms(
    ids: Iterable<bigint>,
    changedIds: ReadonlySet<bigint> = new Set(),
  ): bigint[] {
    const nowMs = this.now();
    const fresh: bigint[] = [];
    const live: bigint[] = [];
    const waiting: bigint[] = [];
    for (const id of ids) {
      if (this.settledRoomIds.has(id)) continue;
      const visit = this.visits.get(id);
      const tracked = this.trackedRooms.get(id);
      if (!visit || changedIds.has(id)) {
        fresh.push(id);
        continue;
      }
      const isLive = tracked !== undefined && !tracked.parked;
      if (isLive) live.push(id);
      if (isLive || nowMs - visit.atMs >= this.parkedCheckMs) waiting.push(id);
    }

    const newestFirst = (a: bigint, b: bigint) => (a > b ? -1 : a < b ? 1 : 0);
    fresh.sort(newestFirst);
    live.sort(newestFirst);
    waiting.sort((a, b) => this.visits.get(a)!.order - this.visits.get(b)!.order);

    const limit = this.maxRoomsPerCycle;
    const selected = new Set<bigint>();
    const take = (queue: readonly bigint[], count: number) => {
      let places = Math.min(count, limit - selected.size);
      for (const id of queue) {
        if (places <= 0) return;
        if (selected.has(id)) continue;
        selected.add(id);
        places--;
      }
    };
    take(fresh, Math.ceil((limit * 3) / 5));
    take(live, Math.ceil(limit / 5));
    take(waiting, Math.ceil(limit / 5));
    for (const queue of [fresh, live, waiting]) take(queue, limit);

    for (const id of selected) this.visits.set(id, { order: this.visitCount++, atMs: nowMs });
    return [...selected];
  }

  /** Exposed for tests: checks tracked rooms on L1 for settlement, delegation or closure. */
  async pollPendingSettlements(): Promise<void> {
    if (this.stopping || this.settlePollInProgress) return;
    this.settlePollInProgress = true;
    try {
      const candidates = this.selectRooms(this.trackedRooms.keys());
      if (candidates.length > 0) await this.reconcileDelegatedOrClosedRooms(candidates);
    } catch (err) {
      this.logger.warn({ event: "watcher_settle_poll_failed", error: formatError(err) });
    } finally {
      this.settlePollInProgress = false;
    }
  }

  /** Exposed for tests: triggers ER resync + log backfill for quiet live rooms. */
  async runPeriodicResync(): Promise<void> {
    if (this.stopping) return;
    const nowMs = this.now();
    for (const tracked of this.trackedRooms.values()) {
      if (!tracked.erSubscription) continue;
      if (nowMs - tracked.lastErActivityMs >= this.resyncIntervalMs) {
        await this.enqueueRoomWork(tracked.roomId, async () => {
          if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
          await tracked.erSubscription?.resync().catch((err) => {
            this.logger.warn({
              event: "watcher_er_resync_failed",
              roomId: tracked.roomId.toString(10),
              error: formatError(err),
            });
          });
          await this.backfillErLogs(tracked);
        });
      }
    }
  }

  private attachL1ProgramSubscription(): void {
    try {
      this.l1ProgramSubId = this.connections.l1.onProgramAccountChange(
        this.programId,
        (keyed) => {
          if (this.stopping) return;
          this.metrics?.recordChainRead();
          this.metrics?.setL1ConnectionState("connected");
          try {
            const room = decodeRoom(keyed.accountInfo.data);
            const roomId = bnToBigInt(room.id);
            if (this.settledRoomIds.has(roomId)) return;
            void this.trackWork(
              this.enqueueRoomWork(roomId, () =>
                this.handleL1RoomUpdate(roomId, keyed.accountId, room),
              ),
            );
          } catch (err) {
            this.logDecodeFailureOnce("watcher_l1_sub_decode_failed", keyed.accountId, err);
          }
        },
        {
          commitment: this.connections.commitment,
          filters: [{ memcmp: { offset: 0, bytes: ROOM_DISCRIMINATOR_B58 } }],
        },
      );
    } catch (err) {
      this.metrics?.setL1ConnectionState("disconnected");
      this.logger.warn({
        event: "watcher_l1_sub_attach_failed",
        error: formatError(err),
      });
    }
  }

  private async reconcileDelegatedOrClosedRooms(roomIds: readonly bigint[]): Promise<void> {
    const entries = roomIds.map((roomId) => ({
      roomId,
      roomAddress: findRoomPda(roomId, this.programId)[0],
    }));
    const pubkeys = entries.map((e) => e.roomAddress);

    const l1Infos = await this.connections.withL1Fallback((conn) =>
      conn.getMultipleAccountsInfo(pubkeys, this.connections.commitment),
    );
    this.metrics?.recordChainRead();

    for (let i = 0; i < entries.length; i++) {
      if (this.stopping) break;
      const { roomId, roomAddress } = entries[i]!;
      if (this.settledRoomIds.has(roomId)) continue;
      const l1Info = l1Infos[i] ?? null;
      await this.enqueueRoomWork(roomId, () => this.reconcileRoom(roomId, roomAddress, l1Info));
    }
  }

  /**
   * Applies one L1 read of a room that discovery did not list. Runs inside the room's queue, so it
   * must never enqueue work for the same room and wait for it.
   */
  private async reconcileRoom(
    roomId: bigint,
    roomAddress: SdkPublicKey,
    l1Info: Awaited<ReturnType<ConnectionManager["l1"]["getAccountInfo"]>>,
  ): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(roomId)) return;

    if (l1Info?.owner.equals(this.programId)) {
      const l1Room = this.tryDecodeRoom("watcher_l1_room_decode_failed", roomAddress, l1Info.data);
      if (l1Room) await this.handleL1RoomUpdate(roomId, roomAddress, l1Room);
      return;
    }

    const delegated = l1Info?.owner.equals(this.delegationProgramId) ?? false;
    if (l1Info && !delegated) return;

    let erInfo: Awaited<ReturnType<ConnectionManager["er"]["getAccountInfo"]>> = null;
    try {
      erInfo = await this.connections.withErFallback((conn) =>
        conn.getAccountInfo(roomAddress, this.connections.commitment),
      );
      this.metrics?.recordChainRead();
    } catch (err) {
      this.logger.warn({
        event: "watcher_er_room_read_failed",
        roomId: roomId.toString(10),
        error: formatError(err),
      });
      // Not on L1 and the ER did not answer: unknown, which is not the same as absent.
      if (!delegated) return;
    }

    if (erInfo || delegated) {
      // A delegated room is followed even before the ER mirrors it.
      const erRoom = erInfo
        ? this.tryDecodeRoom("watcher_er_room_decode_failed", roomAddress, erInfo.data)
        : null;
      const tracked = this.ensureTrackedRoom(roomId, roomAddress);
      this.resetAbsentState(tracked);
      if (erRoom) this.noteRoomSighting(tracked, erRoom, "er");
      await this.parkIfStale(tracked);
      if (!tracked.parked) this.ensureErTracking(tracked);
      else this.retryJoinLookup(tracked);
      return;
    }

    // Both layers answered that the account does not exist.
    if (this.openDbRooms.has(roomId) || this.trackedRooms.has(roomId)) {
      const tracked = this.ensureTrackedRoom(roomId, roomAddress);
      await this.recordAbsentRoom(tracked);
      await this.parkIfStale(tracked);
    }
  }

  /**
   * `finalize_room` only closes a room that never left the lobby. A single missing read proves
   * nothing, because RPC nodes behind a load balancer lag, so the lobby counts as aborted only
   * after several consecutive misses spread over `abortMinElapsedMs`.
   */
  private async recordAbsentRoom(tracked: TrackedRoom): Promise<void> {
    if (!this.canTreatAsAbortedLobby(tracked)) return;
    const nowMs = this.now();
    tracked.absentCount += 1;
    // A parked lobby that disappears needs quick checks again to be closed.
    if (tracked.absentCount === 1) this.noteChange(tracked);
    tracked.firstAbsentAtMs ??= nowMs;
    if (
      tracked.absentCount >= this.abortMinObservations &&
      nowMs - tracked.firstAbsentAtMs >= this.abortMinElapsedMs
    ) {
      await this.handleAbortedLobby(tracked);
    }
  }

  private tryDecodeRoom(event: string, address: SdkPublicKey, data: Buffer): RoomAccount | null {
    try {
      return decodeRoom(data);
    } catch (err) {
      this.logDecodeFailureOnce(event, address, err);
      return null;
    }
  }

  /** Accounts with an old layout stay on chain forever, so each one is logged once. */
  private logDecodeFailureOnce(event: string, address: SdkPublicKey, err: unknown): void {
    const pubkey = address.toBase58();
    const key = `${event}:${pubkey}`;
    if (this.loggedDecodeFailures.has(key)) return;
    this.loggedDecodeFailures.add(key);
    this.logger.warn({ event, pubkey, error: formatError(err) });
  }

  private async handleL1RoomUpdate(
    roomId: bigint,
    roomAddress: SdkPublicKey,
    room: RoomAccount,
  ): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(roomId)) return;

    const stateName = getRoomStateName(room.state);
    const tracked = this.ensureTrackedRoom(roomId, roomAddress);
    this.noteRoomSighting(tracked, room, "l1");

    if (stateName === "ended" || stateName === "settled") {
      await this.finalizeRoomOnL1(tracked);
      return;
    }

    if (stateName === "settling") {
      // Returned to L1 in Settling (awaiting finalize_room). Persist ended + results if not yet saved.
      const l1Snap = await this.connections.withL1Fallback((conn) =>
        fetchRoomSnapshot(conn, roomAddress, {
          commitment: this.connections.commitment,
          programId: this.programId,
        }),
      );
      this.metrics?.recordChainRead();
      if (l1Snap.room) {
        this.registerCreaturesFromSnapshot(tracked, l1Snap);
        if (!tracked.bellSnapshot) {
          tracked.bellSnapshot = l1Snap;
        }
        this.startJoinLookup(tracked, l1Snap.room, getOnchainBotSeats(l1Snap));
        await this.persistEndedSnapshot(tracked, tracked.bellSnapshot);
        await this.parkIfStale(tracked);
      }
      return;
    }

    if (stateName === "lobby") {
      // Fetch PlayerState accounts on L1 (or ER if partially delegated) to get exact human/bot counts.
      const counts = await this.fetchLobbySeatCounts(tracked, room);
      if (counts) {
        tracked.humans = counts.humans;
        tracked.bots = counts.bots;
        this.startJoinLookup(tracked, room, counts.onchainBotSeats);
      }
      await this.persistRoomOnly(tracked, "lobby", null);

      await this.parkIfStale(tracked);
      if (room.delegationComplete && !tracked.parked) {
        this.ensureErTracking(tracked);
      }
      return;
    }

    if (stateName === "running" && !tracked.parked) {
      this.ensureErTracking(tracked);
    }
  }

  /** Returns `null` when the seats could not be read, so the last known counts are kept. */
  private async fetchLobbySeatCounts(
    tracked: TrackedRoom,
    room: RoomAccount,
  ): Promise<{ humans: number; bots: number; onchainBotSeats: Set<number> } | null> {
    const onchainBotSeats = new Set<number>();
    const seats = getOccupiedSeats(tracked.roomAddress, room, this.programId);
    if (seats.length === 0) return { humans: 0, bots: 0, onchainBotSeats };

    const playerAddresses = seats.map((s) => s.playerAddress);
    const infos = await this.connections
      .withL1Fallback((conn) =>
        conn.getMultipleAccountsInfo(playerAddresses, this.connections.commitment),
      )
      .catch(() => null);

    if (!infos) return null;
    this.metrics?.recordChainRead();

    let humans = 0;
    let bots = 0;
    const pageBots = this.getPageBots(tracked, room);
    for (const [i, info] of infos.entries()) {
      if (!info || !info.owner.equals(this.programId)) continue;
      const seat = seats[i]!;
      try {
        const { isBot } = decodePlayerState(info.data);
        if (isBot) onchainBotSeats.add(seat.seatIndex);
        if (isBot || pageBots.has(seat.authority.toBase58())) bots++;
        else humans++;
      } catch {
        // Ignore undecodable or partially initialized seat.
      }
    }
    return { humans, bots, onchainBotSeats };
  }

  /**
   * Bots seated by a guest's own page join with the ordinary `join_room`, so `is_bot` is false on
   * chain. Their join was paid by another player of the same room. Players pay for their own join.
   */
  private getPageBots(tracked: TrackedRoom, room: RoomAccount): Set<string> {
    const seated = new Set(
      room.players.filter((player) => isSeatOccupied(player)).map((player) => player.toBase58()),
    );
    const bots = new Set<string>();
    for (const authority of seated) {
      const payer = tracked.joinPayers.get(authority);
      if (payer !== undefined && payer !== authority && seated.has(payer)) bots.add(authority);
    }
    return bots;
  }

  private getSeatsWithoutPayer(
    tracked: TrackedRoom,
    room: RoomAccount,
    onchainBotSeats: ReadonlySet<number>,
  ): ReturnType<typeof getOccupiedSeats> {
    return getOccupiedSeats(tracked.roomAddress, room, this.programId).filter(
      (seat) =>
        !onchainBotSeats.has(seat.seatIndex) && !tracked.joinPayers.has(seat.authority.toBase58()),
    );
  }

  /** Reads who paid for each join that is not known yet. Returns `false` if any stays unknown. */
  private async lookUpJoinPayers(
    tracked: TrackedRoom,
    room: RoomAccount,
    onchainBotSeats: ReadonlySet<number>,
  ): Promise<boolean> {
    const finality = this.connections.commitment === "finalized" ? "finalized" : "confirmed";
    let complete = true;
    for (const seat of this.getSeatsWithoutPayer(tracked, room, onchainBotSeats)) {
      if (this.stopping) return false;
      const playerPubkey = seat.authority.toBase58();
      const describe = { roomId: tracked.roomId.toString(10), playerPubkey };
      try {
        const payer = await findJoinFeePayer(this.connections, {
          programId: this.programId,
          roomAddress: tracked.roomAddress,
          seat,
          commitment: finality,
        });
        this.metrics?.recordChainRead();
        if (payer !== null) {
          tracked.joinPayers.set(playerPubkey, payer);
          continue;
        }
        this.logger.warn({ event: "watcher_join_not_found", ...describe });
      } catch (err) {
        this.logger.warn({
          event: "watcher_join_read_failed",
          ...describe,
          error: formatError(err),
        });
      }
      complete = false;
    }
    return complete;
  }

  /**
   * Looks up the join payers in the background, so a lobby or a running round never waits for it.
   * What was saved before the answer came is saved again with the right seat counts and bots.
   */
  private startJoinLookup(
    tracked: TrackedRoom,
    room: RoomAccount,
    onchainBotSeats: ReadonlySet<number>,
  ): void {
    if (this.stopping || tracked.joinLookupRunning) return;
    if (this.now() < tracked.nextJoinLookupAtMs) return;
    if (this.getSeatsWithoutPayer(tracked, room, onchainBotSeats).length === 0) return;

    tracked.joinLookupRunning = true;
    void this.trackWork(
      this.lookUpJoinPayers(tracked, room, onchainBotSeats).then((complete) => {
        tracked.joinLookupRunning = false;
        if (!complete) {
          tracked.failedJoinLookups += 1;
          tracked.nextJoinLookupAtMs = this.now() + JOIN_LOOKUP_RETRY_MS;
        }
        return this.enqueueRoomWork(tracked.roomId, () => this.saveAfterJoinLookup(tracked));
      }),
    );
  }

  private async saveAfterJoinLookup(tracked: TrackedRoom): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
    if (tracked.bellSnapshot) {
      await this.persistEndedSnapshot(tracked, tracked.bellSnapshot);
    } else if (tracked.lastErSnapshot?.room) {
      const state = getRoomStateName(tracked.lastErSnapshot.room.state);
      this.updateSeatCounts(tracked, tracked.lastErSnapshot);
      if (state === "lobby" || state === "running") {
        await this.persistRoomOnly(tracked, state, null);
      }
    }
    await this.parkIfStale(tracked);
  }

  private updateSeatCounts(tracked: TrackedRoom, snapshot: RoomSnapshot): void {
    if (!snapshot.room) return;
    const pageBots = this.getPageBots(tracked, snapshot.room);
    const counts = countHumansAndBots(snapshot.room, snapshot.players, pageBots);
    if (counts.humans + counts.bots > 0) {
      tracked.humans = counts.humans;
      tracked.bots = counts.bots;
    }
  }

  private ensureTrackedRoom(roomId: bigint, roomAddress: SdkPublicKey): TrackedRoom {
    const existing = this.trackedRooms.get(roomId);
    if (existing) return existing;

    const fromDb = this.openDbRooms.get(roomId);
    const initialSavedRoomFp = fromDb
      ? roomWriteFingerprint({
          id: fromDb.id,
          roomPda: fromDb.roomPda ?? "",
          status: fromDb.status,
          maxPlayers: fromDb.maxPlayers,
          humans: fromDb.humans,
          bots: fromDb.bots,
          startedAt: fromDb.startedAt,
          endedAt: fromDb.endedAt,
          winner: fromDb.winner,
          startSlot: fromDb.startSlot,
          endSlot: fromDb.endSlot,
          commitSignatures: fromDb.commitSignatures,
        })
      : null;
    const tracked: TrackedRoom = {
      roomId,
      roomAddress,
      roomPda: roomAddress.toBase58(),
      startedAt: fromDb?.startedAt ?? null,
      endedAt: fromDb?.endedAt ?? null,
      lastDbStatus: fromDb?.status ?? "lobby",
      maxPlayers: fromDb?.maxPlayers ?? 6,
      humans: fromDb?.humans ?? 0,
      bots: fromDb?.bots ?? 0,
      startSlot: fromDb?.startSlot ?? null,
      endSlot: fromDb?.endSlot ?? null,
      commitSignatures: new Set(fromDb?.commitSignatures ?? []),
      erSubscription: null,
      erLogListenerId: null,
      erLogConnection: null,
      erChangeUnsubscribe: null,
      lastAppliedSlot: -1,
      lastErSnapshot: null,
      lastErActivityMs: this.now(),
      bellSnapshot: null,
      sawLiveEr: false,
      needsErLogBackfill: false,
      lastSavedRoomFingerprint: initialSavedRoomFp,
      lastSavedEndedFingerprint: null,
      sawLobby: fromDb?.status === "lobby",
      everAdvancedPastLobby: fromDb !== undefined && fromDb.status !== "lobby",
      absentCount: 0,
      firstAbsentAtMs: null,
      settlementAttempts: 0,
      nextSettlementAttemptAtMs: 0,
      joinPayers: new Map(),
      joinLookupRunning: false,
      failedJoinLookups: 0,
      nextJoinLookupAtMs: 0,
      parked: false,
      endedOnL1: false,
      lastChangeAtMs: this.now(),
      lifecycleKeys: { l1: null, er: null },
      round: null,
      loggedErErrors: new Set(),
      saveFailed: false,
      creatureRegistry: new Map(),
      seenStealKeys: new Set(),
      stealRecords: [],
      seenTagKeys: new Set(),
      tagsByPlayer: new Map(),
      tagsIncomplete: fromDb !== undefined && fromDb.status !== "lobby",
      tagsWarningLogged: false,
      unknownStealCreaturesLogged: new Set(),
      seenErSignatures: new Set(),
      seenL1Signatures: new Set(),
      l1HistoryFloorSignature: null,
      seenCashOutKeys: new Set(),
      cashOutEvents: new Map(),
      recoveredTraits: new Map(),
    };
    this.trackedRooms.set(roomId, tracked);
    this.syncMetrics();
    return tracked;
  }

  private noteRoomSighting(tracked: TrackedRoom, room: RoomAccount, layer: "l1" | "er"): void {
    this.resetAbsentState(tracked);
    const key = getLifecycleKey(room);
    if (tracked.lifecycleKeys[layer] !== key) {
      tracked.lifecycleKeys[layer] = key;
      this.noteChange(tracked);
    }
    tracked.maxPlayers = room.maxPlayers;
    if (getRoomStateName(room.state) === "lobby") {
      tracked.sawLobby = true;
    } else {
      tracked.everAdvancedPastLobby = true;
      tracked.round = { endSlot: bnToBigInt(room.endSlot), msPerSlot: room.msPerSlot };
    }
  }

  private noteChange(tracked: TrackedRoom): void {
    tracked.lastChangeAtMs = this.now();
    if (!tracked.parked) return;
    tracked.parked = false;
    this.logger.info({ event: "watcher_room_unparked", roomId: tracked.roomId.toString(10) });
  }

  /**
   * Stops following a room that was left behind: nothing changed for `parkIdleMs`, or its round is
   * `parkOverdueMs` past the end slot. Its saved status stays as it is, however old the room gets.
   */
  private async parkIfStale(tracked: TrackedRoom): Promise<void> {
    if (this.stopping || tracked.parked || this.settledRoomIds.has(tracked.roomId)) return;
    const idleMs = this.now() - tracked.lastChangeAtMs;
    const reason =
      idleMs >= this.parkIdleMs ? "no_change" : this.isRoundOverdue(tracked) ? "overdue" : null;
    if (reason === null) return;

    // Finish what still has to be saved first.
    if (tracked.endedOnL1 || tracked.saveFailed || tracked.joinLookupRunning) return;
    const snapshot = tracked.lastErSnapshot;
    if (
      snapshot?.room &&
      tracked.failedJoinLookups < MAX_JOIN_LOOKUPS_BEFORE_PARKING &&
      this.getSeatsWithoutPayer(tracked, snapshot.room, getOnchainBotSeats(snapshot)).length > 0
    ) {
      return;
    }

    tracked.parked = true;
    await this.detachErTracking(tracked);
    this.logger.info({
      event: "watcher_room_parked",
      roomId: tracked.roomId.toString(10),
      status: tracked.lastDbStatus,
      reason,
    });
  }

  private isRoundOverdue(tracked: TrackedRoom): boolean {
    const snapshot = tracked.lastErSnapshot;
    if (!snapshot?.room) return false;
    const state = getRoomStateName(snapshot.room.state);
    if (state !== "running" && state !== "settling") return false;
    const overdueSlots = Number(BigInt(snapshot.slot) - bnToBigInt(snapshot.room.endSlot));
    return overdueSlots * snapshot.room.msPerSlot > this.parkOverdueMs;
  }

  private retryJoinLookup(tracked: TrackedRoom): void {
    const snapshot = tracked.lastErSnapshot;
    if (snapshot?.room) this.startJoinLookup(tracked, snapshot.room, getOnchainBotSeats(snapshot));
  }

  private resetAbsentState(tracked: TrackedRoom): void {
    tracked.absentCount = 0;
    tracked.firstAbsentAtMs = null;
  }

  private canTreatAsAbortedLobby(tracked: TrackedRoom): boolean {
    return (
      tracked.sawLobby &&
      !tracked.everAdvancedPastLobby &&
      tracked.lastDbStatus === "lobby" &&
      tracked.bellSnapshot === null
    );
  }

  private ensureErTracking(tracked: TrackedRoom): void {
    if (this.stopping || this.settledRoomIds.has(tracked.roomId) || tracked.erSubscription) {
      return;
    }

    this.logger.info({
      event: "watcher_er_tracking_started",
      roomId: tracked.roomId.toString(10),
      roomPda: tracked.roomPda,
    });

    tracked.erSubscription = subscribeRoom(
      tracked.roomAddress,
      (snapshot) => {
        if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
        void this.trackWork(
          this.enqueueRoomWork(tracked.roomId, () => this.handleErSnapshot(tracked, snapshot)),
        );
      },
      {
        connections: this.connections,
        commitment: this.connections.commitment,
        programId: this.programId,
        emitInitial: true,
        onError: (err) => {
          // A room with an old layout fails on every resync, so repeats are not logged.
          const error = formatError(err);
          if (tracked.loggedErErrors.has(error)) return;
          tracked.loggedErErrors.add(error);
          this.logger.warn({
            event: "watcher_er_subscribe_error",
            roomId: tracked.roomId.toString(10),
            error,
          });
        },
        onConnectionState: (state) => {
          this.metrics?.setErConnectionState(state);
          this.logger.info({
            event: "watcher_er_connection_state",
            roomId: tracked.roomId.toString(10),
            state,
          });
          if (state === "disconnected") {
            tracked.needsErLogBackfill = true;
          } else if (state === "connected" && tracked.needsErLogBackfill) {
            tracked.needsErLogBackfill = false;
            void this.trackWork(
              this.enqueueRoomWork(tracked.roomId, async () => {
                if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
                await this.backfillErLogs(tracked);
              }),
            );
          }
        },
      },
    );

    this.attachErLogsListener(tracked, this.connections.er);
    tracked.erChangeUnsubscribe = this.connections.onErChange((nextEr) => {
      if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
      void this.trackWork(
        this.enqueueRoomWork(tracked.roomId, async () => {
          await this.detachErLogsListener(tracked);
          this.attachErLogsListener(tracked, nextEr);
          await this.backfillErLogs(tracked);
        }),
      );
    });

    // Backfill ER logs on attach (recovers steals emitted before a restart or reconnect).
    void this.trackWork(
      this.enqueueRoomWork(tracked.roomId, async () => {
        await this.backfillErLogs(tracked);
      }),
    );
  }

  private attachErLogsListener(tracked: TrackedRoom, erConn: ConnectionManager["er"]): void {
    if (typeof erConn.onLogs !== "function") return;
    try {
      tracked.erLogConnection = erConn;
      tracked.erLogListenerId = erConn.onLogs(
        tracked.roomAddress,
        (logs) => {
          if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
          if (logs.err !== null) return;
          this.metrics?.recordChainRead();
          tracked.lastErActivityMs = this.now();
          this.ingestErStealLogs(tracked, logs.signature, logs.logs);
        },
        this.connections.commitment,
      );
    } catch (err) {
      this.logger.warn({
        event: "watcher_er_onlogs_attach_failed",
        roomId: tracked.roomId.toString(10),
        error: formatError(err),
      });
    }
  }

  private async detachErLogsListener(tracked: TrackedRoom): Promise<void> {
    const id = tracked.erLogListenerId;
    const conn = tracked.erLogConnection;
    tracked.erLogListenerId = null;
    tracked.erLogConnection = null;
    if (id !== null && conn && typeof conn.removeOnLogsListener === "function") {
      await Promise.resolve(conn.removeOnLogsListener(id)).catch(() => undefined);
    }
  }

  private async detachErTracking(tracked: TrackedRoom): Promise<void> {
    const unsubErChange = tracked.erChangeUnsubscribe;
    tracked.erChangeUnsubscribe = null;
    unsubErChange?.();

    const sub = tracked.erSubscription;
    tracked.erSubscription = null;
    if (sub) {
      await sub().catch(() => undefined);
    }
    await this.detachErLogsListener(tracked);
  }

  private ingestErStealLogs(
    tracked: TrackedRoom,
    signature: string,
    logs: readonly string[],
  ): void {
    tracked.seenErSignatures.add(signature);
    const events: CreatureStolenEvent[] = parseStealEvents(logs, this.programId);
    for (let idx = 0; idx < events.length; idx++) {
      const ev = events[idx]!;
      if (!ev.room.equals(tracked.roomAddress)) continue;
      const dedupeKey = `${signature}:${idx}`;
      if (tracked.seenStealKeys.has(dedupeKey)) continue;
      tracked.seenStealKeys.add(dedupeKey);
      tracked.stealRecords.push({
        signature,
        eventIndex: idx,
        thief: ev.thief.toBase58(),
        victim: ev.victim.toBase58(),
        creatureId: ev.creatureId,
        committed: ev.committed,
      });
      this.metrics?.recordSteal();
    }
  }

  /**
   * Backfills `CreatureStolen` events from ER transaction history for `tracked.roomAddress`
   * (used after reconnects, restarts, and before final settlement). Deduplicated by
   * `(signature, eventIndex)`. Returns `false` when an RPC error left a gap. Transactions the ER
   * answers with `null` are read again next time but are no gap, because it drops old history.
   */
  private async backfillErLogs(tracked: TrackedRoom): Promise<boolean> {
    const finality = this.connections.commitment === "finalized" ? "finalized" : "confirmed";
    let complete = true;
    try {
      const sigs = await this.connections.withErFallback((conn) =>
        conn.getSignaturesForAddress(
          tracked.roomAddress,
          { limit: MAX_SIGNATURES_PER_BACKFILL },
          finality,
        ),
      );
      this.metrics?.recordChainRead();

      const pendingSigs = sigs
        .filter((info) => info.err === null && !tracked.seenErSignatures.has(info.signature))
        .map((info) => info.signature);
      for (const signature of pendingSigs) {
        if (this.stopping) break;
        let tx: TransactionLogs | null;
        try {
          tx = await this.connections.withErFallback((conn) =>
            readTransactionLogs(conn, signature, finality),
          );
        } catch (err) {
          // Not marked as seen, so a later backfill reads it again.
          complete = false;
          this.logger.warn({
            event: "watcher_er_tx_read_failed",
            roomId: tracked.roomId.toString(10),
            signature,
            error: formatError(err),
          });
          continue;
        }
        if (!tx) continue;
        if (tx.err !== null) {
          tracked.seenErSignatures.add(signature);
          continue;
        }
        this.ingestErStealLogs(tracked, signature, tx.logs);
      }
    } catch (err) {
      complete = false;
      this.logger.warn({
        event: "watcher_er_log_backfill_failed",
        roomId: tracked.roomId.toString(10),
        error: formatError(err),
      });
    }
    return complete;
  }

  private async handleErSnapshot(tracked: TrackedRoom, snapshot: RoomSnapshot): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
    this.metrics?.recordChainRead();
    this.metrics?.setErConnectionState("connected");
    tracked.lastErActivityMs = this.now();

    if (!snapshot.room) {
      // Room is not (or no longer) present on the ER. Check L1 to see if finalized or aborted.
      // This already runs in the room's queue, so waiting for more queued work would deadlock.
      const l1Info = await this.connections.withL1Fallback((conn) =>
        conn.getAccountInfo(tracked.roomAddress, this.connections.commitment),
      );
      this.metrics?.recordChainRead();
      await this.reconcileRoom(tracked.roomId, tracked.roomAddress, l1Info);
      return;
    }

    tracked.loggedErErrors.clear();
    this.noteRoomSighting(tracked, snapshot.room, "er");
    // Somebody is playing. Re-reads of the same accounts are no sign of life.
    if (snapshot.updatedKind !== "initial" && snapshot.updatedKind !== "resync") {
      tracked.lastChangeAtMs = this.now();
    }
    const nextStateName = getRoomStateName(snapshot.room.state);
    const nextDbStatus = mapOnchainStateToDbStatus(nextStateName);

    // Ignore out-of-order snapshots from older slots unless the lifecycle state advanced.
    if (
      snapshot.updatedKind !== "resync" &&
      snapshot.updatedKind !== "initial" &&
      snapshot.slot < tracked.lastAppliedSlot &&
      nextDbStatus === tracked.lastDbStatus
    ) {
      return;
    }

    const prevSnapshot = tracked.lastErSnapshot;
    tracked.lastAppliedSlot = Math.max(tracked.lastAppliedSlot, snapshot.slot);
    tracked.sawLiveEr = true;

    this.registerCreaturesFromSnapshot(tracked, snapshot);

    if (prevSnapshot && snapshot.updatedKind !== "initial") {
      this.detectProvenTags(tracked, prevSnapshot, snapshot);
    }
    tracked.lastErSnapshot = snapshot;

    this.updateSeatCounts(tracked, snapshot);
    this.startJoinLookup(tracked, snapshot.room, getOnchainBotSeats(snapshot));

    const startSlot = bnToBigInt(snapshot.room.startSlot);
    const endSlot = bnToBigInt(snapshot.room.endSlot);
    if (startSlot > 0n) tracked.startSlot = startSlot;
    if (endSlot > 0n) tracked.endSlot = endSlot;

    if (nextStateName === "lobby") {
      await this.persistRoomOnly(tracked, "lobby", null);
      await this.parkIfStale(tracked);
      return;
    }

    if (nextStateName === "running") {
      if (!tracked.startedAt) {
        tracked.startedAt = new Date(this.now()).toISOString();
      }
      await this.persistRoomOnly(tracked, "running", null);
      await this.parkIfStale(tracked);
      return;
    }

    if (nextStateName === "settling") {
      if (!tracked.endedAt) {
        tracked.endedAt = new Date(this.now()).toISOString();
      }
      // Prefer the ER `Settling` snapshot with the fullest seat hydration (carried creatures returned).
      if (
        !tracked.bellSnapshot ||
        snapshot.players.size >= tracked.bellSnapshot.players.size
      ) {
        tracked.bellSnapshot = snapshot;
      }
      await this.backfillErLogs(tracked);
      await this.persistEndedSnapshot(tracked, tracked.bellSnapshot);
      await this.parkIfStale(tracked);
      return;
    }

    // Ended or Settled observed directly -> verify & finalize against L1.
    await this.finalizeRoomOnL1(tracked);
  }

  private registerCreaturesFromSnapshot(tracked: TrackedRoom, snapshot: RoomSnapshot): void {
    if (snapshot.room) {
      for (const item of snapshot.room.conveyor) {
        if (item?.creature) {
          tracked.creatureRegistry.set(bnToBigInt(item.creature.id), item.creature);
        }
      }
    }
    for (const player of snapshot.players.values()) {
      const carried = player.state.carrying;
      if (carried?.creature) {
        tracked.creatureRegistry.set(bnToBigInt(carried.creature.id), carried.creature);
      }
    }
    for (const base of snapshot.bases.values()) {
      for (const ped of base.state.pedestals) {
        if (ped) {
          tracked.creatureRegistry.set(bnToBigInt(ped.id), ped);
        }
      }
    }
  }

  /**
   * Derives tags strictly from proven state transitions:
   * `raid.rs::tag` is the ONLY instruction in the program that writes `stunned_until_slot`,
   * and it requires `carrier.carrying.kind == Stolen` with `from_base == tagger.base_idx`.
   * If `stunned_until_slot` increases without a prior observed stolen carry (e.g. across a
   * missed snapshot), tags are flagged incomplete and never guessed.
   */
  private detectProvenTags(
    tracked: TrackedRoom,
    prev: RoomSnapshot,
    next: RoomSnapshot,
  ): void {
    const room = next.room ?? prev.room;
    if (!room) return;

    for (const [seat, nextPlayer] of next.players) {
      const prevPlayer = prev.players.get(seat);
      if (!prevPlayer) continue;
      const prevStun = bnToBigInt(prevPlayer.state.stunnedUntilSlot);
      const nextStun = bnToBigInt(nextPlayer.state.stunnedUntilSlot);
      if (nextStun <= prevStun) continue;

      const dedupeKey = `${seat}:${nextStun.toString(10)}`;
      if (tracked.seenTagKeys.has(dedupeKey)) continue;
      tracked.seenTagKeys.add(dedupeKey);

      const prevCarry = prevPlayer.state.carrying;
      if (
        prevCarry &&
        getCarryKindName(prevCarry.kind) === "stolen" &&
        nextPlayer.state.carrying === null
      ) {
        const taggerAuthority = room.players[prevCarry.fromBase];
        if (taggerAuthority && isSeatOccupied(taggerAuthority)) {
          const taggerKey = taggerAuthority.toBase58();
          tracked.tagsByPlayer.set(taggerKey, (tracked.tagsByPlayer.get(taggerKey) ?? 0) + 1);
          this.metrics?.recordTag();
          continue;
        }
      }

      // Stun increased without observed stolen carry -> cannot prove who tagged.
      tracked.tagsIncomplete = true;
      if (!tracked.tagsWarningLogged) {
        tracked.tagsWarningLogged = true;
        this.logger.warn({
          event: "tags_not_available",
          roomId: tracked.roomId.toString(10),
          carrierSeat: seat,
          reason: "stun_observed_without_prior_stolen_carry_snapshot",
        });
      }
    }
  }

  private buildStealStats(tracked: TrackedRoom): Map<string, PlayerStealStats> {
    const stats = new Map<string, { steals: number; stolenFrom: number; biggest: bigint }>();
    const ensure = (pubkey: string) => {
      let entry = stats.get(pubkey);
      if (!entry) {
        entry = { steals: 0, stolenFrom: 0, biggest: 0n };
        stats.set(pubkey, entry);
      }
      return entry;
    };

    for (const record of tracked.stealRecords) {
      const thiefEntry = ensure(record.thief);
      thiefEntry.steals += 1;

      const victimEntry = ensure(record.victim);
      victimEntry.stolenFrom += 1;

      const creature = tracked.creatureRegistry.get(record.creatureId);
      if (creature) {
        const value = creatureBankValueMilli(creature.species, creature.rarity, creature.mutation);
        if (value > thiefEntry.biggest) {
          thiefEntry.biggest = value;
        }
      } else if (!tracked.unknownStealCreaturesLogged.has(record.creatureId)) {
        tracked.unknownStealCreaturesLogged.add(record.creatureId);
        this.logger.warn({
          event: "stolen_creature_value_unavailable",
          roomId: tracked.roomId.toString(10),
          creatureId: record.creatureId.toString(10),
          signature: record.signature,
          reason: "creature_not_observed_in_any_snapshot",
        });
      }
    }

    const out = new Map<string, PlayerStealStats>();
    for (const [pubkey, entry] of stats) {
      out.set(pubkey, {
        steals: entry.steals,
        stolenFrom: entry.stolenFrom,
        biggestStealValueMilli: entry.biggest,
      });
    }
    return out;
  }

  /**
   * Remembers what the database holds, so an unchanged room is not written again. A lost race
   * (`concurrent_update`) wrote nothing and must be retried. A refused `status_regression` is
   * final, and it proves that the room has left the lobby.
   */
  private noteRoomWrite(
    tracked: TrackedRoom,
    res: UpsertRoomResult,
    roomFingerprint: string,
    endedFingerprint: string | null,
  ): void {
    if (res.status !== "lobby") tracked.everAdvancedPastLobby = true;
    tracked.saveFailed = !res.applied && res.reason !== "status_regression";
    if (tracked.saveFailed) return;
    tracked.lastSavedRoomFingerprint = roomFingerprint;
    if (endedFingerprint !== null) tracked.lastSavedEndedFingerprint = endedFingerprint;
    if (res.applied) tracked.lastDbStatus = res.status;
  }

  private async persistRoomOnly(
    tracked: TrackedRoom,
    status: DbRoomStatus,
    winner: string | null,
  ): Promise<void> {
    const input: RoomWriteInput = {
      id: tracked.roomId,
      roomPda: tracked.roomPda,
      status,
      maxPlayers: tracked.maxPlayers,
      humans: tracked.humans,
      bots: tracked.bots,
      startedAt: tracked.startedAt,
      endedAt: tracked.endedAt,
      winner,
      startSlot: tracked.startSlot,
      endSlot: tracked.endSlot,
      commitSignatures: [...tracked.commitSignatures].slice(0, MAX_COMMIT_SIGNATURES),
    };

    const fp = roomWriteFingerprint(input);
    if (tracked.lastSavedRoomFingerprint === fp) {
      return;
    }

    try {
      const res = await this.store.upsertRoom(input);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
      } else {
        this.noteRoomWrite(tracked, res, fp, null);
      }
    } catch (err) {
      tracked.saveFailed = true;
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_room_write_failed",
        roomId: tracked.roomId.toString(10),
        status,
        error: formatError(err),
      });
    }
  }

  private async persistEndedSnapshot(
    tracked: TrackedRoom,
    snapshot: RoomSnapshot,
    cashedOutCreatures: readonly CashedOutCreatureRecord[] = [],
  ): Promise<void> {
    if (!snapshot.room) return;
    const outcome = computeRoundResults({
      roomId: tracked.roomId,
      roomAddress: tracked.roomAddress,
      room: snapshot.room,
      players: snapshot.players,
      bases: snapshot.bases,
      stealStatsByPlayer: this.buildStealStats(tracked),
      tagsByPlayer: tracked.tagsByPlayer,
      cashedOutCreatures,
      pageBots: this.getPageBots(tracked, snapshot.room),
    });

    tracked.humans = outcome.humans;
    tracked.bots = outcome.bots;
    if (!tracked.endedAt) {
      tracked.endedAt = new Date(this.now()).toISOString();
    }

    const roomInput: RoomWriteInput = {
      id: tracked.roomId,
      roomPda: tracked.roomPda,
      status: "ended",
      maxPlayers: snapshot.room.maxPlayers,
      humans: outcome.humans,
      bots: outcome.bots,
      startedAt: tracked.startedAt,
      endedAt: tracked.endedAt,
      winner: outcome.winner,
      startSlot: tracked.startSlot ?? bnToBigInt(snapshot.room.startSlot),
      endSlot: tracked.endSlot ?? bnToBigInt(snapshot.room.endSlot),
      commitSignatures: [...tracked.commitSignatures].slice(0, MAX_COMMIT_SIGNATURES),
    };

    const roomFp = roomWriteFingerprint(roomInput);
    const endedFp = `${roomFp}|${resultsWriteFingerprint(outcome.results)}`;
    if (tracked.lastSavedEndedFingerprint === endedFp) {
      return;
    }

    try {
      const res = await this.store.saveRoomWithResults(roomInput, outcome.results);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
      } else {
        this.noteRoomWrite(tracked, res, roomFp, endedFp);
      }
    } catch (err) {
      tracked.saveFailed = true;
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_ended_results_write_failed",
        roomId: tracked.roomId.toString(10),
        error: formatError(err),
      });
    }
  }

  /**
   * Finalizes a room once L1 shows `RoomState::Ended` (or `Settled`):
   * - Scans L1 history for commit/finalize signatures and `CreatureCashedOut` events, and reads
   *   who paid for each join to tell bots from players.
   * - A failed read leaves the room `ended` and is retried with exponential backoff. After
   *   `maxSettlementAttempts` the room settles anyway and logs `settled_with_incomplete_history`.
   * - L1 wins over the ER bell snapshot, see `chooseFinalSnapshot`.
   */
  private async finalizeRoomOnL1(tracked: TrackedRoom): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
    if (this.now() < tracked.nextSettlementAttemptAtMs) return;

    const l1Snap = await this.connections.withL1Fallback((conn) =>
      fetchRoomSnapshot(conn, tracked.roomAddress, {
        commitment: this.connections.commitment,
        programId: this.programId,
      }),
    );
    this.metrics?.recordChainRead();

    if (!l1Snap.room) {
      // A missing room here can be a lagging RPC node — never abort, retry on the next poll.
      this.logger.warn({
        event: "watcher_l1_finalize_room_missing",
        roomId: tracked.roomId.toString(10),
        roomPda: tracked.roomPda,
      });
      return;
    }

    const l1State = getRoomStateName(l1Snap.room.state);
    if (l1State !== "ended" && l1State !== "settled") {
      return;
    }

    tracked.endedOnL1 = true;
    this.noteRoomSighting(tracked, l1Snap.room, "l1");
    this.registerCreaturesFromSnapshot(tracked, l1Snap);

    // Recovers steals if the watcher missed (part of) the live round and the ER still has the logs.
    const erLogsRead = await this.backfillErLogs(tracked);
    if (!tracked.sawLiveEr && !tracked.tagsWarningLogged) {
      tracked.tagsIncomplete = true;
      tracked.tagsWarningLogged = true;
      this.logger.warn({
        event: "tags_not_available",
        roomId: tracked.roomId.toString(10),
        reason: "settled_from_l1_without_live_er_observation",
      });
    }

    // Scan L1 history for commit/finalize signatures and CreatureCashedOut events.
    const l1HistoryRead = await this.scanL1RoomHistory(tracked, l1Snap);
    const onchainBotSeats = getOnchainBotSeats(l1Snap);
    const joinsRead = await this.lookUpJoinPayers(tracked, l1Snap.room, onchainBotSeats);

    const cashedOutEvents = [...tracked.cashOutEvents.values()];
    const authoritative = this.chooseFinalSnapshot(tracked, l1Snap, cashedOutEvents);

    // Build CashedOutCreatureRecord list; recover traits for any creature absent from authoritative pedestals.
    const presentIds = new Set<bigint>();
    for (const base of authoritative.bases.values()) {
      for (const ped of base.state.pedestals) {
        if (ped) presentIds.add(bnToBigInt(ped.id));
      }
    }

    const cashedOutRecords: CashedOutCreatureRecord[] = [];
    const missingTraitEvents: CreatureCashedOutEvent[] = [];
    const traitsByAsset = new Map<string, CashedOutCreatureRecord["traits"]>();

    for (const ev of cashedOutEvents) {
      const knownRec =
        tracked.creatureRegistry.get(ev.creatureId) ??
        tracked.recoveredTraits.get(ev.asset.toBase58());
      if (knownRec) {
        traitsByAsset.set(ev.asset.toBase58(), {
          species: knownRec.species,
          rarity: knownRec.rarity,
          mutation: knownRec.mutation,
        });
      } else if (!presentIds.has(ev.creatureId)) {
        missingTraitEvents.push(ev);
      }
    }

    let traitsRead = true;
    if (missingTraitEvents.length > 0) {
      const recovery = await this.recoverCashedOutCreaturesBatch(
        tracked.roomId,
        missingTraitEvents,
      );
      traitsRead = !recovery.rpcFailed;
      for (const [assetKey, traits] of recovery.traitsByAsset) {
        traitsByAsset.set(assetKey, traits);
        if (traits) {
          tracked.recoveredTraits.set(assetKey, traits);
          this.metrics?.recordCashOutRecovered();
        }
      }
    }

    // A shutdown cuts the reads above short. Never seal a room from a partial scan.
    if (this.stopping) return;

    for (const ev of cashedOutEvents) {
      const assetKey = ev.asset.toBase58();
      cashedOutRecords.push({
        creatureId: ev.creatureId,
        owner: ev.owner.toBase58(),
        asset: assetKey,
        traits: traitsByAsset.get(assetKey) ?? null,
      });
    }

    const reads = {
      l1SeatsRead: isSnapshotCompleteForRoom(l1Snap),
      l1HistoryRead,
      erLogsRead,
      traitsRead,
      joinsRead,
    };
    if (Object.values(reads).includes(false)) {
      tracked.settlementAttempts += 1;
      if (tracked.settlementAttempts < this.maxSettlementAttempts) {
        const delayMs = Math.min(
          MAX_SETTLEMENT_RETRY_BACKOFF_MS,
          this.settlementRetryBaseMs * Math.pow(2, tracked.settlementAttempts - 1),
        );
        tracked.nextSettlementAttemptAtMs = this.now() + delayMs;
        this.logger.warn({
          event: "watcher_settlement_retry_scheduled",
          roomId: tracked.roomId.toString(10),
          attempt: tracked.settlementAttempts,
          maxAttempts: this.maxSettlementAttempts,
          delayMs,
          ...reads,
        });
        // Results saved at the bell are better than ones from a partial scan, so keep them.
        if (tracked.lastDbStatus !== "ended" && isSnapshotCompleteForRoom(authoritative)) {
          await this.persistEndedSnapshot(tracked, authoritative, cashedOutRecords);
        }
        return;
      }
      this.logger.warn({
        event: "settled_with_incomplete_history",
        roomId: tracked.roomId.toString(10),
        attempts: tracked.settlementAttempts,
        ...reads,
      });
      if (!joinsRead) {
        this.logger.warn({
          event: "seat_bot_status_unknown",
          roomId: tracked.roomId.toString(10),
          players: this.getSeatsWithoutPayer(tracked, l1Snap.room, onchainBotSeats).map((seat) =>
            seat.authority.toBase58(),
          ),
          resolution: "using_onchain_is_bot",
        });
      }
    }

    const outcome = computeRoundResults({
      roomId: tracked.roomId,
      roomAddress: tracked.roomAddress,
      room: authoritative.room!,
      players: authoritative.players,
      bases: authoritative.bases,
      stealStatsByPlayer: this.buildStealStats(tracked),
      tagsByPlayer: tracked.tagsByPlayer,
      cashedOutCreatures: cashedOutRecords,
      pageBots: this.getPageBots(tracked, l1Snap.room),
    });

    for (const missing of outcome.incompletePlayers) {
      this.logger.warn({
        event: "net_worth_incomplete",
        roomId: tracked.roomId.toString(10),
        playerPubkey: missing.playerPubkey,
        creatureId: missing.creatureId.toString(10),
        asset: missing.asset,
        reason: "cashed_out_creature_traits_unavailable",
      });
    }

    if (!tracked.endedAt) {
      tracked.endedAt = new Date(this.now()).toISOString();
    }

    const startSlot = bnToBigInt(authoritative.room!.startSlot);
    const endSlot = bnToBigInt(authoritative.room!.endSlot);

    const roomInput: RoomWriteInput = {
      id: tracked.roomId,
      roomPda: tracked.roomPda,
      status: "settled",
      maxPlayers: authoritative.room!.maxPlayers,
      humans: outcome.humans,
      bots: outcome.bots,
      startedAt: tracked.startedAt,
      endedAt: tracked.endedAt,
      winner: outcome.winner,
      startSlot: tracked.startSlot ?? (startSlot > 0n ? startSlot : null),
      endSlot: tracked.endSlot ?? (endSlot > 0n ? endSlot : null),
      commitSignatures: [...tracked.commitSignatures].slice(0, MAX_COMMIT_SIGNATURES),
    };

    try {
      const res = await this.store.saveRoomWithResults(roomInput, outcome.results);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
        this.logger.info({
          event: "room_settled",
          roomId: tracked.roomId.toString(10),
          winner: outcome.winner,
          players: outcome.results.length,
          commitSignatures: roomInput.commitSignatures.length,
          incompleteNetWorthCount: outcome.incompletePlayers.length,
        });
      }
    } catch (err) {
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_settlement_write_failed",
        roomId: tracked.roomId.toString(10),
        error: formatError(err),
      });
    }
  }

  /**
   * The ER bell snapshot was taken before anyone could cash out, but its accounts arrive one by
   * one, so the first `Settling` snapshot can pair a new Room with old players or bases. It is used
   * only when it is complete and agrees with L1. Otherwise L1 wins, and the caller adds the
   * cashed-out creatures back.
   */
  private chooseFinalSnapshot(
    tracked: TrackedRoom,
    l1Snap: RoomSnapshot,
    cashOuts: readonly CreatureCashedOutEvent[],
  ): RoomSnapshot {
    const bell = tracked.bellSnapshot;
    if (!bell?.room || !l1Snap.room) return l1Snap;

    if (!isSnapshotCompleteForRoom(bell)) {
      this.logger.warn({
        event: "er_bell_snapshot_incomplete",
        roomId: tracked.roomId.toString(10),
        resolution: "using_l1_snapshot",
      });
      return l1Snap;
    }
    // Seats missing on L1 are a lagging read. Without them its cash and creatures would be zero.
    if (!isSnapshotCompleteForRoom(l1Snap)) return bell;

    const discrepancies = compareErAndL1Snapshots(
      { room: bell.room, players: bell.players, bases: bell.bases },
      { room: l1Snap.room, players: l1Snap.players, bases: l1Snap.bases },
      new Set(cashOuts.map((ev) => ev.creatureId)),
    );
    // A creature that is gone from L1 can also sit on the wrong base of a stale bell snapshot. It
    // would then count for that base and again for the player who cashed it out.
    const misplacedCashOuts = cashOuts
      .filter((ev) => {
        const seat = bell.room!.players.findIndex((player) => player.equals(ev.owner));
        const pedestals = bell.bases.get(seat)?.state.pedestals ?? [];
        return !pedestals.some((ped) => ped && bnToBigInt(ped.id) === ev.creatureId);
      })
      .map((ev) => ev.creatureId.toString(10));
    if (discrepancies.length === 0 && misplacedCashOuts.length === 0) return bell;

    this.logger.warn({
      event: "er_l1_state_mismatch",
      roomId: tracked.roomId.toString(10),
      discrepancies,
      misplacedCashOuts,
      resolution: "using_l1_snapshot",
    });
    return l1Snap;
  }

  /** Returns `false` when a read failed or a transaction was not available yet. */
  private async scanL1RoomHistory(tracked: TrackedRoom, l1Snap: RoomSnapshot): Promise<boolean> {
    const addressesToScan: SdkPublicKey[] = [tracked.roomAddress];
    // If any committed steals were seen on ER, also check occupied bases for L1 commit receipts.
    if (tracked.stealRecords.some((r) => r.committed)) {
      for (const base of l1Snap.bases.values()) {
        addressesToScan.push(base.address);
      }
    }

    const finality = this.connections.commitment === "finalized" ? "finalized" : "confirmed";
    let complete = true;

    for (const address of addressesToScan) {
      if (this.stopping) break;
      let sigs: Awaited<ReturnType<ConnectionManager["l1"]["getSignaturesForAddress"]>>;
      try {
        sigs = await this.connections.withL1Fallback((conn) =>
          conn.getSignaturesForAddress(
            address,
            { limit: MAX_SIGNATURES_PER_BACKFILL },
            finality,
          ),
        );
        this.metrics?.recordChainRead();
      } catch (err) {
        complete = false;
        this.logger.warn({
          event: "watcher_l1_signatures_read_failed",
          roomId: tracked.roomId.toString(10),
          address: address.toBase58(),
          error: formatError(err),
        });
        continue;
      }

      const isRoomAddr = address.equals(tracked.roomAddress);
      for (const { signature, err: txError } of sigs) {
        if (this.stopping) break;
        if (isRoomAddr && signature === tracked.l1HistoryFloorSignature) break;
        if (txError !== null || tracked.seenL1Signatures.has(signature)) continue;
        let tx: TransactionLogs | null;
        try {
          tx = await this.connections.withL1Fallback((conn) =>
            readTransactionLogs(conn, signature, finality),
          );
        } catch (err) {
          complete = false;
          this.logger.warn({
            event: "watcher_l1_tx_read_failed",
            roomId: tracked.roomId.toString(10),
            signature,
            error: formatError(err),
          });
          continue;
        }
        if (!tx) {
          // The signature is listed, so the transaction exists and this node just lacks it.
          complete = false;
          continue;
        }
        tracked.seenL1Signatures.add(signature);
        if (tx.err !== null) continue;
        const { logs } = tx;

        if (isL1CommitOrFinalizeLog(logs, this.programId, this.delegationProgramId)) {
          tracked.commitSignatures.add(signature);
        }

        const cashOuts = parseCreatureCashedOut(logs, this.programId);
        for (let idx = 0; idx < cashOuts.length; idx++) {
          const ev = cashOuts[idx]!;
          if (!ev.room.equals(tracked.roomAddress)) continue;
          const dedupeKey = `${signature}:${idx}`;
          if (tracked.seenCashOutKeys.has(dedupeKey)) continue;
          tracked.seenCashOutKeys.add(dedupeKey);
          tracked.cashOutEvents.set(ev.asset.toBase58(), ev);
        }

        // Signatures are returned newest-first; once we reach lobby setup on the Room PDA,
        // all older transactions predate delegation and cannot be finalize_room or cash_out.
        if (
          isRoomAddr &&
          logs.some(
            (line) =>
              line.includes("Instruction: DelegateRoom") ||
              line.includes("Instruction: CreateRoom"),
          )
        ) {
          tracked.l1HistoryFloorSignature = signature;
          break;
        }
      }
    }

    return complete;
  }

  private async recoverCashedOutCreaturesBatch(
    roomId: bigint,
    events: readonly CreatureCashedOutEvent[],
  ): Promise<{
    traitsByAsset: Map<string, CashedOutCreatureRecord["traits"]>;
    rpcFailed: boolean;
  }> {
    const out = new Map<string, CashedOutCreatureRecord["traits"]>();
    const assets = events.map((ev) => ev.asset);
    try {
      const infos = await this.connections.withL1Fallback((conn) =>
        conn.getMultipleAccountsInfo(assets, this.connections.commitment),
      );
      this.metrics?.recordChainRead();
      for (let i = 0; i < events.length; i++) {
        const ev = events[i]!;
        const info = infos[i];
        const assetKey = ev.asset.toBase58();
        if (!info) {
          out.set(assetKey, null);
          continue;
        }
        try {
          const attrs = decodeCoreAssetAttributes(info.data);
          const traits = creatureTraitsFromAttributes(attrs);
          out.set(assetKey, traits);
          if (traits) {
            this.logger.info({
              event: "cashed_out_creature_recovered",
              roomId: roomId.toString(10),
              creatureId: ev.creatureId.toString(10),
              asset: assetKey,
              traits,
            });
          }
        } catch (err) {
          out.set(assetKey, null);
          this.logger.warn({
            event: "cashed_out_creature_recovery_failed",
            roomId: roomId.toString(10),
            creatureId: ev.creatureId.toString(10),
            asset: assetKey,
            error: formatError(err),
          });
        }
      }
      return { traitsByAsset: out, rpcFailed: false };
    } catch (err) {
      for (const ev of events) {
        out.set(ev.asset.toBase58(), null);
        this.logger.warn({
          event: "cashed_out_creature_recovery_failed",
          roomId: roomId.toString(10),
          creatureId: ev.creatureId.toString(10),
          asset: ev.asset.toBase58(),
          error: formatError(err),
        });
      }
      return { traitsByAsset: out, rpcFailed: true };
    }
  }

  /**
   * Aborted lobbies (`abort_room` + `finalize_room` closes the `Room` account on L1)
   * are marked `status = 'settled'` with `winner = null`, `ended_at` set, and zero
   * `results` rows so they disappear from open-room queries without polluting leaderboards
   * and cannot be resurrected by stale `lobby` writes.
   */
  private async handleAbortedLobby(tracked: TrackedRoom): Promise<void> {
    const input: RoomWriteInput = {
      id: tracked.roomId,
      roomPda: tracked.roomPda,
      status: "settled",
      maxPlayers: tracked.maxPlayers,
      humans: tracked.humans,
      bots: tracked.bots,
      startedAt: tracked.startedAt,
      endedAt: tracked.endedAt ?? new Date(this.now()).toISOString(),
      winner: null,
      startSlot: tracked.startSlot,
      endSlot: tracked.endSlot,
      commitSignatures: [...tracked.commitSignatures].slice(0, MAX_COMMIT_SIGNATURES),
    };

    try {
      // The index may have failed to load, or another watcher saw the round start.
      const stored = await this.store.getRoom(tracked.roomId);
      if (stored && stored.status !== "lobby" && stored.status !== "settled") {
        tracked.everAdvancedPastLobby = true;
        return;
      }
      const res = await this.store.upsertRoom(input);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
        this.metrics?.recordAbortedLobbyClosed();
        this.logger.info({
          event: "room_aborted",
          roomId: tracked.roomId.toString(10),
          roomPda: tracked.roomPda,
        });
      }
    } catch (err) {
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_aborted_lobby_write_failed",
        roomId: tracked.roomId.toString(10),
        error: formatError(err),
      });
    }
  }

  private async markRoomSettledLocally(tracked: TrackedRoom): Promise<void> {
    this.settledRoomIds.add(tracked.roomId);
    this.openDbRooms.delete(tracked.roomId);
    this.trackedRooms.delete(tracked.roomId);
    this.visits.delete(tracked.roomId);
    await this.detachErTracking(tracked);
    this.syncMetrics();
  }

  private enqueueRoomWork(roomId: bigint, fn: () => Promise<void>): Promise<void> {
    const prev = this.roomQueues.get(roomId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(fn)
      .catch((err) => {
        this.logger.error({
          event: "watcher_room_task_error",
          roomId: roomId.toString(10),
          error: formatError(err),
        });
      });

    this.roomQueues.set(roomId, next);
    const cleanup = next.finally(() => {
      if (this.roomQueues.get(roomId) === next) {
        this.roomQueues.delete(roomId);
      }
    });
    return this.trackWork(cleanup);
  }

  private trackWork<T>(promise: Promise<T>): Promise<T> {
    const wrapped = promise.then(
      () => undefined,
      () => undefined,
    );
    this.inFlight.add(wrapped);
    void wrapped.finally(() => {
      this.inFlight.delete(wrapped);
    });
    return promise;
  }

  private syncMetrics(): void {
    this.metrics?.setTrackedRoomIds(this.trackedRooms.keys());
    this.metrics?.setSettledRoomsCount(this.settledRoomIds.size);
  }
}
