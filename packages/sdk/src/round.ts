import type { PublicKey } from "@solana/web3.js";
import {
  ARENA_CONTRACT,
  CONVEYOR_RIDE_DURATION_MS,
  msToSlots,
  type MoveValidationContext,
  type PointPx,
} from "shared";
import { getRoomStateName, type BeltItem, type PlayerStateAccount } from "./accounts.js";
import type { SnatchersClient } from "./client.js";
import {
  buildBuyInsuranceIx,
  buildBuyIx,
  buildDepositIx,
  buildDropIx,
  buildGrabIx,
  buildLockDoorIx,
  buildPlaceIx,
  buildSellToBankIx,
  buildTagIx,
  stolenFromSeat,
  type SeatActionParams,
} from "./instructions.js";
import type { MoveSender, MoveSenderOptions } from "./moveSender.js";
import type { U64Input } from "./pda.js";
import type { TransactionSigner } from "./signer.js";
import type { ConnectionState, RoomSnapshot, RoomSubscription } from "./subscribe.js";

/** Slots per second that the estimate may fall, so a too-early estimate corrects itself. */
const CLOCK_DECAY_SLOTS_PER_SEC = 2;

/** The crank writes the room every second, so a running round this quiet has lost its socket. */
const SILENT_AFTER_MS = 4_000;
/** A new socket gets longer than that before the next try. A slow phone needs the time. */
const RECONNECT_EVERY_MS = 8_000;
const SILENCE_CHECK_MS = 1_000;

/**
 * Estimates the current ER slot between account updates. Delivery delays only make an observed
 * slot look older, so the newest estimate wins.
 */
export class SlotClock {
  private offset: number | undefined;
  private observedAt = 0;

  constructor(readonly msPerSlot: number) {}

  observe(slot: number, atMs: number = Date.now()): void {
    const offset = slot - atMs / this.msPerSlot;
    if (this.offset === undefined) {
      this.offset = offset;
    } else {
      const elapsedSec = Math.max(0, atMs - this.observedAt) / 1000;
      this.offset = Math.max(offset, this.offset - elapsedSec * CLOCK_DECAY_SLOTS_PER_SEC);
    }
    this.observedAt = atMs;
  }

  /** Current slot, or 0 before the first observation. */
  now(atMs: number = Date.now()): number {
    if (this.offset === undefined) return 0;
    return Math.max(0, Math.floor(this.offset + atMs / this.msPerSlot));
  }

  /** Milliseconds until `slot`, 0 when it has passed. */
  msUntil(slot: number, atMs: number = Date.now()): number {
    if (this.offset === undefined) return 0;
    return Math.max(0, (slot - this.offset) * this.msPerSlot - atMs);
  }
}

/** Where a belt item is at `slot`, or null once it left the belt. Same math as `crank_tick`. */
export function beltItemPosition(item: BeltItem, slot: number, msPerSlot: number): PointPx | null {
  const { startPx, lengthPx } = ARENA_CONTRACT.belt;
  const rideSlots = msToSlots(CONVEYOR_RIDE_DURATION_MS, msPerSlot);
  const elapsed = Math.min(Math.max(0, slot - item.spawnSlot.toNumber()), rideSlots);
  const travelled = Math.floor((elapsed * lengthPx) / rideSlots);
  const offset = item.position + (item.fromRight ? -travelled : travelled);
  if (offset < 0 || offset >= lengthPx) return null;
  return { x: startPx.x + offset, y: startPx.y };
}

export type RoundListener = (next: RoomSnapshot, previous: RoomSnapshot | null) => void;

export interface RoundFeedOptions {
  onError?: (error: unknown) => void;
  onConnectionState?: (state: ConnectionState) => void;
}

/** One subscription and one slot clock for a live round, shared by every seat this process plays. */
export class RoundFeed {
  readonly clock: SlotClock;
  private current: RoomSnapshot;
  private readonly listeners = new Set<RoundListener>();
  private subscription: RoomSubscription | undefined;
  private watchdog: ReturnType<typeof setInterval> | undefined;
  private lastUpdateAt = Date.now();
  private reconnectedAt = 0;

  private constructor(
    readonly client: SnatchersClient,
    readonly room: PublicKey,
    initial: RoomSnapshot,
    msPerSlot: number,
  ) {
    this.current = initial;
    this.clock = new SlotClock(msPerSlot);
    this.clock.observe(initial.slot);
  }

  /** Reads the delegated room from the ER and follows it. The round must have started. */
  static async open(
    client: SnatchersClient,
    room: PublicKey,
    options: RoundFeedOptions = {},
  ): Promise<RoundFeed> {
    const initial = await client.fetchRoomSnapshot(room);
    if (!initial.room) throw new Error("The room is not on the rollup");
    const feed = new RoundFeed(client, room, initial, initial.room.msPerSlot);
    feed.subscription = client.subscribeRoom(room, (next) => feed.apply(next), options);
    feed.watchdog = setInterval(
      () => feed.reconnectWhenSilent(options.onConnectionState),
      SILENCE_CHECK_MS,
    );
    return feed;
  }

  get snapshot(): RoomSnapshot {
    return this.current;
  }

  onUpdate(listener: RoundListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    clearInterval(this.watchdog);
    this.listeners.clear();
    await this.subscription?.();
  }

  /** A socket can die without a close event. Then only the missing updates show it. */
  private reconnectWhenSilent(onConnectionState: RoundFeedOptions["onConnectionState"]): void {
    const now = Date.now();
    if (now - this.lastUpdateAt < SILENT_AFTER_MS) return;
    if (now - this.reconnectedAt < RECONNECT_EVERY_MS) return;
    if (getRoomStateName(this.current.room!.state) !== "running") return;
    this.reconnectedAt = now;
    onConnectionState?.("disconnected");
    this.client.connections.reconnectEr();
  }

  private apply(next: RoomSnapshot): void {
    this.lastUpdateAt = Date.now();
    // A subscription that is still loading must not hide what the first read already returned.
    if (!next.room || next.players.size < this.current.players.size) return;
    if (next.bases.size < this.current.bases.size) return;
    const previous = this.current;
    this.current = next;
    this.clock.observe(next.slot, next.timestampMs);
    for (const listener of [...this.listeners]) listener(next, previous);
  }
}

export interface SeatClientOptions {
  feed: RoundFeed;
  seat: number;
  /** The session key, or the player's own key. */
  signer: TransactionSigner;
  /** Required when `signer` is a session key. */
  sessionToken?: PublicKey | null;
  onRewind?: MoveSenderOptions["onRewind"];
  onBlocked?: MoveSenderOptions["onBlocked"];
  onMoveError?: MoveSenderOptions["onError"];
}

/**
 * Plays one seat of a running round: movement and every action, signed by one key. Actions resolve
 * with the ER signature and reject with the typed program error.
 */
export class SeatClient {
  readonly mover: MoveSender;
  private readonly unsubscribe: () => void;

  constructor(private readonly options: SeatClientOptions) {
    const { feed, seat, signer } = options;
    const { x, y, authority } = this.state;
    this.mover = feed.client.createMoveSender(signer, {
      room: feed.room,
      playerAuthority: authority,
      sessionToken: options.sessionToken ?? null,
      start: { x, y },
      ownBaseIdx: seat,
      getContext: () => this.moveContext(),
      onRewind: options.onRewind,
      onBlocked: options.onBlocked,
      onError: options.onMoveError,
    });
    this.mover.confirm(x, y);
    this.unsubscribe = feed.onUpdate(() => this.mover.confirm(this.state.x, this.state.y));
  }

  /** This player's confirmed state. */
  get state(): PlayerStateAccount {
    const player = this.options.feed.snapshot.players.get(this.options.seat);
    if (!player) throw new Error(`Seat ${this.options.seat} is not in this round`);
    return player.state;
  }

  /** What the program will check a move against right now. */
  moveContext(): Omit<MoveValidationContext, "playerBaseIndex"> {
    const { feed } = this.options;
    const state = this.state;
    return {
      carrying: state.carrying !== null,
      stunnedUntilSlot: state.stunnedUntilSlot.toNumber(),
      nowSlot: feed.clock.now(),
      bases: ARENA_CONTRACT.bases.map(({ index }) => ({
        baseIndex: index,
        active: feed.snapshot.bases.has(index),
        lockUntilSlot: feed.snapshot.bases.get(index)?.state.lockUntilSlot.toNumber() ?? 0,
      })),
    };
  }

  buy(beltSlot: number, expectedCreatureId: U64Input): Promise<string> {
    return this.act(buildBuyIx({ ...this.params(), beltSlot, expectedCreatureId }));
  }

  place(pedestalIdx: number): Promise<string> {
    return this.act(buildPlaceIx({ ...this.params(), pedestalIdx }));
  }

  sellToBank(pedestalIdx: number): Promise<string> {
    return this.act(buildSellToBankIx({ ...this.params(), pedestalIdx }));
  }

  buyInsurance(pedestalIdx: number): Promise<string> {
    return this.act(buildBuyInsuranceIx({ ...this.params(), pedestalIdx }));
  }

  lockDoor(): Promise<string> {
    return this.act(buildLockDoorIx(this.params()));
  }

  grab(rivalIdx: number, pedestalIdx: number): Promise<string> {
    return this.act(buildGrabIx({ ...this.params(), rivalIdx, pedestalIdx }));
  }

  tag(carrierIdx: number): Promise<string> {
    return this.act(buildTagIx({ ...this.params(), carrierIdx }));
  }

  deposit(): Promise<string> {
    return this.act(buildDepositIx({ ...this.params(), victimIdx: stolenFromSeat(this.state) }));
  }

  drop(): Promise<string> {
    return this.act(buildDropIx({ ...this.params(), victimIdx: stolenFromSeat(this.state) }));
  }

  stop(): void {
    this.unsubscribe();
    this.mover.stop();
  }

  private params(): SeatActionParams {
    const { feed, seat, signer, sessionToken } = this.options;
    return {
      payer: signer.publicKey,
      room: feed.room,
      players: feed.snapshot.room!.players,
      baseIdx: seat,
      sessionToken: sessionToken ?? null,
    };
  }

  private act(instruction: Parameters<SnatchersClient["sendAndConfirmEr"]>[1]): Promise<string> {
    return this.options.feed.client.sendAndConfirmEr(this.options.signer, instruction);
  }
}
