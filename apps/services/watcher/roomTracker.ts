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
import type { WatcherMetrics } from "./health.js";
import { formatError, jsonLogger, type Logger } from "./logger.js";
import {
  compareErAndL1Snapshots,
  computeRoundResults,
  countHumansAndBots,
  creatureBankValueMilli,
  type CashedOutCreatureRecord,
  type DbRoomStatus,
  type PlayerStealStats,
  type RoomWriteInput,
} from "./results.js";
import type { StoredRoomRecord, WatcherStore } from "./store.js";

const MAX_SIGNATURES_PER_BACKFILL = 100;
const MAX_COMMIT_SIGNATURES = 50;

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
  readonly seenCashOutKeys: Set<string>;
  readonly cashOutEvents: Map<string, CreatureCashedOutEvent>;
}

function bnToBigInt(value: { toString(base?: number): string }): bigint {
  return BigInt(value.toString(10));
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
  private readonly now: () => number;
  private readonly enableTimers: boolean;

  private readonly trackedRooms = new Map<bigint, TrackedRoom>();
  private readonly settledRoomIds = new Set<bigint>();
  private readonly openDbRooms = new Map<bigint, StoredRoomRecord>();
  private readonly roomQueues = new Map<bigint, Promise<void>>();
  private readonly inFlight = new Set<Promise<void>>();

  private l1ProgramSubId: number | null = null;
  private discoveryTimer: ReturnType<typeof setInterval> | null = null;
  private settleTimer: ReturnType<typeof setInterval> | null = null;
  private resyncTimer: ReturnType<typeof setInterval> | null = null;
  private knownNextRoomId = 0n;
  private scanCursor: bigint | null = null;
  private started = false;
  private stopping = false;
  private discoveryInProgress = false;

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
    this.now = options.now ?? (() => Date.now());
    this.enableTimers = options.enableTimers ?? true;
  }

  getTrackedRoomIds(): bigint[] {
    return [...this.trackedRooms.keys()];
  }

  getSettledRoomIds(): bigint[] {
    return [...this.settledRoomIds];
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

      const seenOnL1 = new Set<bigint>();
      const decodedL1: Array<{
        roomId: bigint;
        roomAddress: SdkPublicKey;
        room: RoomAccount;
      }> = [];

      for (const entry of l1Rooms) {
        try {
          const room = decodeRoom(entry.account.data);
          const roomId = bnToBigInt(room.id);
          seenOnL1.add(roomId);
          if (!this.settledRoomIds.has(roomId)) {
            decodedL1.push({ roomId, roomAddress: entry.pubkey, room });
          }
        } catch (err) {
          this.logger.warn({
            event: "watcher_l1_room_decode_failed",
            pubkey: entry.pubkey.toBase58(),
            error: formatError(err),
          });
        }
      }

      let budget = this.maxRoomsPerCycle;

      // Process non-settled rooms discovered directly on L1 (bounded per cycle).
      for (const item of decodedL1) {
        if (budget <= 0 || this.stopping) break;
        budget--;
        await this.enqueueRoomWork(item.roomId, () =>
          this.handleL1RoomUpdate(item.roomId, item.roomAddress, item.room),
        );
      }

      // Reconcile known open DB / tracked rooms that are currently delegated or closed on L1.
      const missingOpenIds = new Set<bigint>();
      for (const id of this.openDbRooms.keys()) {
        if (!this.settledRoomIds.has(id) && !seenOnL1.has(id)) {
          missingOpenIds.add(id);
        }
      }
      for (const id of this.trackedRooms.keys()) {
        if (!this.settledRoomIds.has(id) && !seenOnL1.has(id)) {
          missingOpenIds.add(id);
        }
      }

      // Also scan unseen room IDs from `Config.nextRoomId` (bounded by remaining budget)
      // so rooms created AND delegated while the watcher was offline are still discovered.
      if (budget > 0 && !this.stopping) {
        const config = await this.connections
          .withL1Fallback((conn) =>
            fetchConfig(conn, {
              commitment: this.connections.commitment,
              programId: this.programId,
            }),
          )
          .catch(() => null);

        if (config) {
          const nextRoomId = bnToBigInt(config.nextRoomId);
          // Always prioritize newly created room IDs (newest-first) before continuing older backfill.
          if (nextRoomId > this.knownNextRoomId) {
            for (
              let id = nextRoomId - 1n;
              id >= this.knownNextRoomId && missingOpenIds.size < budget;
              id--
            ) {
              if (!this.settledRoomIds.has(id) && !seenOnL1.has(id)) {
                missingOpenIds.add(id);
              }
              if (id === 0n) break;
            }
            if (this.scanCursor === null || this.scanCursor >= nextRoomId) {
              this.scanCursor = nextRoomId > 0n ? nextRoomId - 1n : 0n;
            }
            this.knownNextRoomId = nextRoomId;
          }

          if (nextRoomId > 0n && missingOpenIds.size < budget) {
            if (this.scanCursor === null || this.scanCursor < 0n) {
              this.scanCursor = nextRoomId - 1n;
            }
            let checked = 0;
            const scanLimit = Math.min(budget - missingOpenIds.size, this.maxRoomsPerCycle);
            while (checked < scanLimit && this.scanCursor >= 0n) {
              const candidate: bigint = this.scanCursor;
              this.scanCursor = candidate > 0n ? candidate - 1n : -1n;
              if (
                this.settledRoomIds.has(candidate) ||
                seenOnL1.has(candidate) ||
                missingOpenIds.has(candidate)
              ) {
                continue;
              }
              missingOpenIds.add(candidate);
              checked++;
            }
            if (this.scanCursor < 0n) {
              this.scanCursor = nextRoomId - 1n;
            }
          }
        }
      }

      const toInspect = [...missingOpenIds].slice(0, Math.max(0, budget));
      if (toInspect.length > 0 && !this.stopping) {
        await this.reconcileDelegatedOrClosedRooms(toInspect);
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

  /** Exposed for tests: checks L1 settlement status for rooms in `ended` / `settling` or delegated. */
  async pollPendingSettlements(): Promise<void> {
    if (this.stopping) return;
    const candidates: bigint[] = [];
    for (const [id, tracked] of this.trackedRooms) {
      if (this.settledRoomIds.has(id)) continue;
      if (
        tracked.lastDbStatus === "ended" ||
        tracked.bellSnapshot !== null ||
        tracked.lastDbStatus === "lobby" ||
        tracked.lastDbStatus === "running"
      ) {
        candidates.push(id);
      }
      if (candidates.length >= this.maxRoomsPerCycle) break;
    }
    if (candidates.length > 0) {
      await this.reconcileDelegatedOrClosedRooms(candidates);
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
            this.logger.warn({
              event: "watcher_l1_sub_decode_failed",
              pubkey: keyed.accountId.toBase58(),
              error: formatError(err),
            });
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
      const l1Info = l1Infos[i];

      await this.enqueueRoomWork(roomId, async () => {
        if (this.stopping || this.settledRoomIds.has(roomId)) return;

        if (!l1Info) {
          // Account absent on L1. Check ER before concluding aborted lobby.
          const erInfo = await this.connections
            .withErFallback((conn) => conn.getAccountInfo(roomAddress, this.connections.commitment))
            .catch(() => null);
          if (erInfo) {
            this.metrics?.recordChainRead();
            const erRoom = decodeRoom(erInfo.data);
            const tracked = this.ensureTrackedRoom(roomId, roomAddress, erRoom);
            this.ensureErTracking(tracked);
            return;
          }
          // Account is gone on both L1 and ER. If we previously knew about it (open in DB or tracked),
          // it was an aborted lobby closed by `finalize_room`.
          if (this.openDbRooms.has(roomId) || this.trackedRooms.has(roomId)) {
            await this.handleAbortedLobby(roomId, roomAddress);
          }
          return;
        }

        if (l1Info.owner.equals(this.delegationProgramId)) {
          // Currently delegated to the ER! Ensure we are following it on ER.
          const erRoomInfo = await this.connections
            .withErFallback((conn) => conn.getAccountInfo(roomAddress, this.connections.commitment))
            .catch(() => null);
          if (erRoomInfo) {
            this.metrics?.recordChainRead();
            const erRoom = decodeRoom(erRoomInfo.data);
            const tracked = this.ensureTrackedRoom(roomId, roomAddress, erRoom);
            this.ensureErTracking(tracked);
          } else {
            // Delegated on L1, ER hasn't mirrored or ER temporarily unreachable: still attach ER subscription.
            const tracked = this.ensureTrackedRoom(roomId, roomAddress, null);
            this.ensureErTracking(tracked);
          }
          return;
        }

        if (l1Info.owner.equals(this.programId)) {
          const l1Room = decodeRoom(l1Info.data);
          await this.handleL1RoomUpdate(roomId, roomAddress, l1Room);
        }
      });
    }
  }

  private async handleL1RoomUpdate(
    roomId: bigint,
    roomAddress: SdkPublicKey,
    room: RoomAccount,
  ): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(roomId)) return;

    const stateName = getRoomStateName(room.state);
    const tracked = this.ensureTrackedRoom(roomId, roomAddress, room);
    tracked.maxPlayers = room.maxPlayers;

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
        await this.persistEndedSnapshot(tracked, tracked.bellSnapshot);
      }
      return;
    }

    if (stateName === "lobby") {
      // Fetch PlayerState accounts on L1 (or ER if partially delegated) to get exact human/bot counts.
      const counts = await this.fetchLobbySeatCounts(roomAddress, room);
      tracked.humans = counts.humans;
      tracked.bots = counts.bots;
      await this.persistRoomOnly(tracked, "lobby", null);

      if (room.delegationComplete) {
        this.ensureErTracking(tracked);
      }
      return;
    }

    if (stateName === "running") {
      this.ensureErTracking(tracked);
    }
  }

  private async fetchLobbySeatCounts(
    roomAddress: SdkPublicKey,
    room: RoomAccount,
  ): Promise<{ humans: number; bots: number }> {
    const seats = getOccupiedSeats(roomAddress, room, this.programId);
    if (seats.length === 0) return { humans: 0, bots: 0 };

    const playerAddresses = seats.map((s) => s.playerAddress);
    const infos = await this.connections
      .withL1Fallback((conn) =>
        conn.getMultipleAccountsInfo(playerAddresses, this.connections.commitment),
      )
      .catch(() => null);

    let humans = 0;
    let bots = 0;
    if (infos) {
      this.metrics?.recordChainRead();
      for (const info of infos) {
        if (!info || !info.owner.equals(this.programId)) continue;
        try {
          const decoded = decodePlayerState(info.data);
          if (decoded.isBot) bots++;
          else humans++;
        } catch {
          // Ignore undecodable or partially initialized seat.
        }
      }
    }
    return { humans, bots };
  }

  private ensureTrackedRoom(
    roomId: bigint,
    roomAddress: SdkPublicKey,
    room: RoomAccount | null,
  ): TrackedRoom {
    const existing = this.trackedRooms.get(roomId);
    if (existing) {
      if (room) {
        existing.maxPlayers = room.maxPlayers;
      }
      return existing;
    }

    const fromDb = this.openDbRooms.get(roomId);
    const tracked: TrackedRoom = {
      roomId,
      roomAddress,
      roomPda: roomAddress.toBase58(),
      startedAt: fromDb?.startedAt ?? null,
      endedAt: fromDb?.endedAt ?? null,
      lastDbStatus: fromDb?.status ?? "lobby",
      maxPlayers: room?.maxPlayers ?? fromDb?.maxPlayers ?? 6,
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
      creatureRegistry: new Map(),
      seenStealKeys: new Set(),
      stealRecords: [],
      seenTagKeys: new Set(),
      tagsByPlayer: new Map(),
      tagsIncomplete: fromDb !== undefined && fromDb.status !== "lobby",
      tagsWarningLogged: false,
      unknownStealCreaturesLogged: new Set(),
      seenErSignatures: new Set(),
      seenCashOutKeys: new Set(),
      cashOutEvents: new Map(),
    };
    this.trackedRooms.set(roomId, tracked);
    this.syncMetrics();
    return tracked;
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
          this.logger.warn({
            event: "watcher_er_subscribe_error",
            roomId: tracked.roomId.toString(10),
            error: formatError(err),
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
      this.enqueueRoomWork(tracked.roomId, () => this.backfillErLogs(tracked)),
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
   * `(signature, eventIndex)`.
   */
  private async backfillErLogs(tracked: TrackedRoom): Promise<void> {
    const er = this.connections.er;
    if (
      typeof er.getSignaturesForAddress !== "function" ||
      typeof er.getTransaction !== "function"
    ) {
      return;
    }

    const finality = this.connections.commitment === "finalized" ? "finalized" : "confirmed";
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
      const txList = await this.fetchTransactionsBatch("er", pendingSigs, finality);
      for (let i = 0; i < pendingSigs.length; i++) {
        if (this.stopping) break;
        const signature = pendingSigs[i]!;
        const tx = txList[i];
        if (!tx?.meta || tx.meta.err !== null) {
          tracked.seenErSignatures.add(signature);
          continue;
        }
        const logMessages = tx.meta.logMessages ?? [];
        this.ingestErStealLogs(tracked, signature, logMessages);
      }
    } catch (err) {
      this.logger.warn({
        event: "watcher_er_log_backfill_failed",
        roomId: tracked.roomId.toString(10),
        error: formatError(err),
      });
    }
  }

  private async handleErSnapshot(tracked: TrackedRoom, snapshot: RoomSnapshot): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;
    this.metrics?.recordChainRead();
    this.metrics?.setErConnectionState("connected");
    tracked.lastErActivityMs = this.now();

    if (!snapshot.room) {
      // Room is not (or no longer) present on the ER. Check L1 to see if finalized or aborted.
      await this.reconcileDelegatedOrClosedRooms([tracked.roomId]);
      return;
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
    tracked.maxPlayers = snapshot.room.maxPlayers;

    this.registerCreaturesFromSnapshot(tracked, snapshot);

    if (prevSnapshot && snapshot.updatedKind !== "initial") {
      this.detectProvenTags(tracked, prevSnapshot, snapshot);
    }
    tracked.lastErSnapshot = snapshot;

    const counts = countHumansAndBots(snapshot.room, snapshot.players);
    if (counts.humans + counts.bots > 0) {
      tracked.humans = counts.humans;
      tracked.bots = counts.bots;
    }

    const startSlot = bnToBigInt(snapshot.room.startSlot);
    const endSlot = bnToBigInt(snapshot.room.endSlot);
    if (startSlot > 0n) tracked.startSlot = startSlot;
    if (endSlot > 0n) tracked.endSlot = endSlot;

    if (nextStateName === "lobby") {
      await this.persistRoomOnly(tracked, "lobby", null);
      return;
    }

    if (nextStateName === "running") {
      if (!tracked.startedAt) {
        tracked.startedAt = new Date(this.now()).toISOString();
      }
      await this.persistRoomOnly(tracked, "running", null);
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

    try {
      const res = await this.store.upsertRoom(input);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
      } else if (res.applied) {
        tracked.lastDbStatus = res.status;
      }
    } catch (err) {
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_room_write_failed",
        roomId: tracked.roomId.toString(10),
        status,
        error: formatError(err),
      });
    }
  }

  private async persistEndedSnapshot(tracked: TrackedRoom, snapshot: RoomSnapshot): Promise<void> {
    if (!snapshot.room) return;
    const outcome = computeRoundResults({
      roomId: tracked.roomId,
      roomAddress: tracked.roomAddress,
      room: snapshot.room,
      players: snapshot.players,
      bases: snapshot.bases,
      stealStatsByPlayer: this.buildStealStats(tracked),
      tagsByPlayer: tracked.tagsByPlayer,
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

    try {
      const res = await this.store.saveRoomWithResults(roomInput, outcome.results);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
      } else if (res.applied) {
        tracked.lastDbStatus = "ended";
      }
    } catch (err) {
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
   * - Prefers the last ER `Settling` snapshot (pre-cash-out) and cross-checks it against L1.
   * - Scans L1 transactions for commit/finalize signatures and `CreatureCashedOut` events.
   * - When settling purely from L1 (e.g. room ended while the service was down), recovers
   *   missing cashed-out creatures from their Metaplex Core Asset attributes or logs
   *   `net_worth_incomplete`.
   */
  private async finalizeRoomOnL1(tracked: TrackedRoom): Promise<void> {
    if (this.stopping || this.settledRoomIds.has(tracked.roomId)) return;

    const l1Snap = await this.connections.withL1Fallback((conn) =>
      fetchRoomSnapshot(conn, tracked.roomAddress, {
        commitment: this.connections.commitment,
        programId: this.programId,
      }),
    );
    this.metrics?.recordChainRead();

    if (!l1Snap.room) {
      await this.handleAbortedLobby(tracked.roomId, tracked.roomAddress);
      return;
    }

    const l1State = getRoomStateName(l1Snap.room.state);
    if (l1State !== "ended" && l1State !== "settled") {
      return;
    }

    this.registerCreaturesFromSnapshot(tracked, l1Snap);

    // Best-effort ER log backfill (recovers steals if watcher missed the live round and ER retains logs).
    if (!tracked.sawLiveEr) {
      await this.backfillErLogs(tracked);
      if (!tracked.tagsWarningLogged) {
        tracked.tagsIncomplete = true;
        tracked.tagsWarningLogged = true;
        this.logger.warn({
          event: "tags_not_available",
          roomId: tracked.roomId.toString(10),
          reason: "settled_from_l1_without_live_er_observation",
        });
      }
    } else {
      await this.backfillErLogs(tracked);
    }

    // Scan L1 history for commit/finalize signatures and CreatureCashedOut events.
    await this.scanL1RoomHistory(tracked, l1Snap);

    const cashedOutEvents = [...tracked.cashOutEvents.values()];
    const cashedOutIds = new Set<bigint>(cashedOutEvents.map((e) => e.creatureId));

    // Choose authoritative pre-cash-out snapshot: prefer ER bell snapshot, cross-checked against L1.
    const authoritative =
      tracked.bellSnapshot && tracked.bellSnapshot.room ? tracked.bellSnapshot : l1Snap;

    if (tracked.bellSnapshot && tracked.bellSnapshot.room) {
      const discrepancies = compareErAndL1Snapshots(
        {
          room: tracked.bellSnapshot.room,
          players: tracked.bellSnapshot.players,
          bases: tracked.bellSnapshot.bases,
        },
        {
          room: l1Snap.room,
          players: l1Snap.players,
          bases: l1Snap.bases,
        },
        cashedOutIds,
      );
      if (discrepancies.length > 0) {
        this.logger.warn({
          event: "er_l1_state_mismatch",
          roomId: tracked.roomId.toString(10),
          discrepancies,
        });
      }
    }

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
      const knownRec = tracked.creatureRegistry.get(ev.creatureId);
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

    if (missingTraitEvents.length > 0) {
      const recovered = await this.recoverCashedOutCreaturesBatch(
        tracked.roomId,
        missingTraitEvents,
      );
      for (const [assetKey, traits] of recovered) {
        traitsByAsset.set(assetKey, traits);
        if (traits) {
          this.metrics?.recordCashOutRecovered();
        }
      }
    }

    for (const ev of cashedOutEvents) {
      const assetKey = ev.asset.toBase58();
      cashedOutRecords.push({
        creatureId: ev.creatureId,
        owner: ev.owner.toBase58(),
        asset: assetKey,
        traits: traitsByAsset.get(assetKey) ?? null,
      });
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

  private async scanL1RoomHistory(tracked: TrackedRoom, l1Snap: RoomSnapshot): Promise<void> {
    const l1 = this.connections.l1;
    if (
      typeof l1.getSignaturesForAddress !== "function" ||
      typeof l1.getTransaction !== "function"
    ) {
      return;
    }

    const addressesToScan: SdkPublicKey[] = [tracked.roomAddress];
    // If any committed steals were seen on ER, also check occupied bases for L1 commit receipts.
    if (tracked.stealRecords.some((r) => r.committed)) {
      for (const base of l1Snap.bases.values()) {
        addressesToScan.push(base.address);
      }
    }

    const seenL1Sigs = new Set<string>();
    const finality = this.connections.commitment === "finalized" ? "finalized" : "confirmed";

    for (const address of addressesToScan) {
      if (this.stopping) break;
      const sigs = await this.connections
        .withL1Fallback((conn) =>
          conn.getSignaturesForAddress(
            address,
            { limit: MAX_SIGNATURES_PER_BACKFILL },
            finality,
          ),
        )
        .catch(() => []);
      this.metrics?.recordChainRead();

      const pendingSigs = sigs
        .filter((info) => info.err === null && !seenL1Sigs.has(info.signature))
        .map((info) => {
          seenL1Sigs.add(info.signature);
          return info.signature;
        });

      const isRoomAddr = address.equals(tracked.roomAddress);
      for (const signature of pendingSigs) {
        if (this.stopping) break;
        const tx = await this.connections
          .withL1Fallback((conn) =>
            conn.getTransaction(signature, {
              commitment: finality,
              maxSupportedTransactionVersion: 0,
            }),
          )
          .catch(() => null);
        if (!tx?.meta || tx.meta.err !== null) continue;
        const logs = tx.meta.logMessages ?? [];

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
          break;
        }
      }
    }
  }

  private async fetchTransactionsBatch(
    layer: "l1" | "er",
    signatures: readonly string[],
    finality: "confirmed" | "finalized",
  ): Promise<Array<{ meta?: { err: unknown; logMessages?: string[] | null } | null } | null>> {
    if (signatures.length === 0) return [];
    const results: Array<{ meta?: { err: unknown; logMessages?: string[] | null } | null } | null> =
      [];
    const runWithFallback = <T>(
      fn: (c: ConnectionManager["l1"]) => Promise<T>,
    ): Promise<T> =>
      layer === "l1"
        ? this.connections.withL1Fallback((c) => fn(c))
        : this.connections.withErFallback((c) => fn(c));

    for (const sig of signatures) {
      if (this.stopping) break;
      const tx = await runWithFallback((c) =>
        c.getTransaction(sig, {
          commitment: finality,
          maxSupportedTransactionVersion: 0,
        }),
      ).catch(() => null);
      results.push(tx);
    }
    return results;
  }

  private async recoverCashedOutCreaturesBatch(
    roomId: bigint,
    events: readonly CreatureCashedOutEvent[],
  ): Promise<Map<string, CashedOutCreatureRecord["traits"]>> {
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
    }
    return out;
  }

  /**
   * Aborted lobbies (`abort_room` + `finalize_room` closes the `Room` account on L1)
   * are marked `status = 'settled'` with `winner = null`, `ended_at` set, and zero
   * `results` rows so they disappear from open-room queries without polluting leaderboards
   * and cannot be resurrected by stale `lobby` writes.
   */
  private async handleAbortedLobby(roomId: bigint, roomAddress: SdkPublicKey): Promise<void> {
    const tracked = this.ensureTrackedRoom(roomId, roomAddress, null);
    if (!tracked.endedAt) {
      tracked.endedAt = new Date(this.now()).toISOString();
    }

    const input: RoomWriteInput = {
      id: roomId,
      roomPda: tracked.roomPda,
      status: "settled",
      maxPlayers: tracked.maxPlayers,
      humans: tracked.humans,
      bots: tracked.bots,
      startedAt: tracked.startedAt,
      endedAt: tracked.endedAt,
      winner: null,
      startSlot: tracked.startSlot,
      endSlot: tracked.endSlot,
      commitSignatures: [...tracked.commitSignatures].slice(0, MAX_COMMIT_SIGNATURES),
    };

    try {
      const res = await this.store.upsertRoom(input);
      this.metrics?.recordDbWrite();
      if (res.status === "settled") {
        await this.markRoomSettledLocally(tracked);
        this.metrics?.recordAbortedLobbyClosed();
        this.logger.info({
          event: "room_aborted",
          roomId: roomId.toString(10),
          roomPda: tracked.roomPda,
        });
      }
    } catch (err) {
      this.metrics?.recordDbWriteError();
      this.logger.error({
        event: "watcher_aborted_lobby_write_failed",
        roomId: roomId.toString(10),
        error: formatError(err),
      });
    }
  }

  private async markRoomSettledLocally(tracked: TrackedRoom): Promise<void> {
    this.settledRoomIds.add(tracked.roomId);
    this.openDbRooms.delete(tracked.roomId);
    this.trackedRooms.delete(tracked.roomId);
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
