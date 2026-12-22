import { ACTION_DELAY_MS } from "bots";
import { ComputeBudgetProgram, type PublicKey } from "@solana/web3.js";
import {
  MAX_SPONSORED_COMMITS,
  RoundFeed,
  SeatClient,
  SnatchersProgramError,
  beltItemPosition,
  buildEndRoundIx,
  getCarryKindName,
  getRoomStateName,
  getSeatAccounts,
  type Carried,
  type ConnectionState,
  type CreatureRec,
  type RoomSnapshot,
  type SnatchersClient,
  type SnatchersErrorName,
  type TransactionSigner,
} from "sdk";
import {
  ARENA_CONTRACT,
  DOOR_LOCK_DURATION_MS,
  LOCK_COUNTDOWN_THRESHOLD_MS,
  LocalMovementController,
  MAX_STEP_PX,
  isInsideBase,
  type MutationId,
  type PointPx,
  type RarityId,
  type SpeciesId,
} from "shared";
import type { FxBus } from "../fx/events";
import type { HudToast, HudToastKind, HudViewModel } from "../hud/types";
import type { MoveVector } from "../input/types";
import type { BaseRenderState, CreatureRenderState, PlayerRenderState } from "../render/types";
import { hudModel, seatName } from "./hudModel";
import { RemoteTrack } from "./remoteTrack";
import { bankValue, creatureName, roundEvents } from "./roundEvents";
import { REACH_PX, freePedestal, insuranceTarget, interactTarget, tagTarget } from "./targets";

/** Local and confirmed position may differ this much for this long before the client gives in. */
const MAX_DRIFT_PX = 160;
const MAX_DRIFT_MS = 2_000;
const TOAST_MS = 5_000;
const MAX_TOASTS = 3;
/** A second press of E right after a purchase must not throw the creature away. */
const DROP_GUARD_MS = 1_200;
/** How long a buy, grab or tag waits for the steps to it. They can be this late. */
const REACH_TIMEOUT_MS = 800;
/** A lock that was asked for longer ago than this no longer helps. */
const LOCK_PRESS_MAX_AGE_MS = 1_500;
/** Zero to one more step lands between the last one that was sent and the action. */
const LANDING_LEAD_PX = MAX_STEP_PX / 2;
/** Pause between automatic attempts to store a creature at home. */
const STORE_RETRY_MS = 1_000;
const L1_COMMIT_TIMEOUT_MS = 15_000;
const L1_COMMIT_POLL_MS = 800;
const BELL_COUNTDOWN_SEC = 10;
/** The crank rings the bell. This long after the end, a player's page does it instead. */
const LATE_BELL_MS = 3_000;
const BELL_COMPUTE_UNITS = 600_000;

const REJECTION_TEXT: Partial<Record<SnatchersErrorName, string>> = {
  NotInRange: "Too far away",
  AlreadyCarrying: "Your hands are full",
  Stunned: "You're stunned",
  NoFreePedestal: "No free pedestal. Sell one first",
  InsufficientCash: "Not enough cash",
  EmptyBeltSlot: "Somebody was faster",
  EmptyPedestal: "Somebody was faster",
  NotCarrying: "You aren't carrying anything",
  DepositCrossingRequired: "Step out and carry it over your own line",
  LockRecharging: "The lock is still recharging",
  DoorLocked: "That door is locked",
  BeltFull: "The belt is full. Try again in a moment",
  RoundNotRunning: "The round is over",
};

export interface LiveRoundOptions {
  client: SnatchersClient;
  room: PublicKey;
  /** The local player's wallet, or null to watch. */
  authority: PublicKey | null;
  /** Session key that signs moves and actions. */
  signer?: TransactionSigner;
  sessionToken?: PublicKey | null;
  bus: FxBus;
  explorerTxUrl: (signature: string) => string | null;
  onConnectionState?: (state: ConnectionState) => void;
  onBell?: () => void;
  onError?: (error: unknown) => void;
}

export interface LiveFrame {
  readonly players: readonly PlayerRenderState[];
  readonly bases: readonly BaseRenderState[];
  readonly creatures: readonly CreatureRenderState[];
}

/**
 * One running round as the browser plays it: walks the local player ahead of the chain, smooths
 * everybody else, turns input into actions, and reports what happened. It knows nothing about the
 * DOM or the renderer, so a script can drive it too.
 */
export class LiveRound {
  readonly localSeat: number | null;
  private readonly seat: SeatClient | null = null;
  private readonly movement: LocalMovementController | null = null;
  private readonly tracks = new Map<number, RemoteTrack>();
  private toasts: (HudToast & { readonly until: number })[] = [];
  private toastSeq = 0;
  private busy = false;
  private locking = false;
  /** When the player asked for a door lock that has to wait for the action in flight. */
  private lockPressedAt: number | null = null;
  private depositing = false;
  private distancePx = 0;
  private steals = 0;
  private carryingSince = 0;
  private nextStoreAt = 0;
  /** Creature that already got the "no free pedestal" message. */
  private fullFor: string | null = null;
  private driftSince: number | null = null;
  private bellSecond = BELL_COUNTDOWN_SEC + 1;
  private readonly lockPhase = new Map<number, "locked" | "ending">();
  private rang = false;
  private nextBellAttemptAt: number | null = null;
  private closed = false;

  private constructor(
    readonly feed: RoundFeed,
    private readonly options: LiveRoundOptions,
  ) {
    const { authority, signer } = options;
    const own = [...feed.snapshot.players.values()].find(
      (player) => authority !== null && player.authority.equals(authority),
    );
    this.localSeat = own?.seatIndex ?? null;
    for (const player of feed.snapshot.players.values()) this.track(player.seatIndex, player.state);
    if (own && signer) {
      this.movement = new LocalMovementController(own.state.x, own.state.y);
      this.seat = new SeatClient({
        feed,
        seat: own.seatIndex,
        signer,
        sessionToken: options.sessionToken,
        onBlocked: () => this.returnToConfirmed(),
        onMoveError: options.onError,
      });
    }
    feed.onUpdate((next, previous) => this.apply(next, previous));
    this.apply(feed.snapshot, null);
  }

  static async open(options: LiveRoundOptions): Promise<LiveRound> {
    const feed = await RoundFeed.open(options.client, options.room, {
      onError: options.onError,
      onConnectionState: options.onConnectionState,
    });
    return new LiveRound(feed, options);
  }

  get snapshot(): RoomSnapshot {
    return this.feed.snapshot;
  }

  /** Where the local player stands on screen. */
  get position(): PointPx | null {
    return this.movement?.getPosition() ?? null;
  }

  /** Whether the bell has rung. True from the start for a page that opens after the round. */
  get isOver(): boolean {
    return this.rang;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.seat?.stop();
    await this.feed.close();
  }

  /** Advances the local player by one frame and returns everything there is to draw. */
  frame(input: MoveVector, deltaMs: number, nowMs: number = Date.now()): LiveFrame {
    this.walk(input, deltaMs, nowMs);
    this.countDown(nowMs);
    return {
      players: this.renderPlayers(nowMs),
      bases: this.renderBases(nowMs),
      creatures: this.renderCreatures(nowMs),
    };
  }

  hud(nowMs: number = Date.now()): HudViewModel | null {
    if (this.localSeat === null) return null;
    this.toasts = this.toasts.filter((toast) => toast.until > nowMs);
    return hudModel(this.snapshot, this.localSeat, this.feed.clock, this.toasts, nowMs);
  }

  /** What the tutorial needs to follow the player's progress. */
  progress() {
    const me = this.localSeat === null ? null : this.snapshot.players.get(this.localSeat)?.state;
    const seat = this.localSeat ?? 0;
    const at = this.position ?? { x: 0, y: 0 };
    const pedestals = this.snapshot.bases.get(seat)?.state.pedestals ?? [];
    return {
      distanceMovedPx: this.distancePx,
      carrying: me?.carrying ? getCarryKindName(me.carrying.kind) : null,
      ownedCount: pedestals.filter(Boolean).length,
      stolenCount: this.steals,
      insideOwnBase: isInsideBase(at, ARENA_CONTRACT.bases[seat]!),
      beingRobbed: this.isBeingRobbed(),
      roundRunning: !this.rang,
    };
  }

  // ---- Actions ----------------------------------------------------------------------------------

  async interact(): Promise<void> {
    const at = this.position;
    if (!this.seat || !at || this.localSeat === null) return;
    const target = interactTarget(this.snapshot, this.localSeat, at, this.feed.clock.now());
    const { seat } = this;
    switch (target.kind) {
      case "none":
        this.refuse(target.reason);
        return;
      case "buy": {
        const item = this.snapshot.room!.conveyor[target.beltSlot]!;
        const cash = Number(seat.state.cash.toString());
        if (cash < item.creature.price * 1000) {
          this.refuse(`${creatureName(item.creature)} costs ${item.creature.price} cash`);
          return;
        }
        await this.act(
          () => seat.buy(target.beltSlot, target.creatureId),
          () => {
            this.options.bus.emit({ type: "buy" });
            this.toast("info", `Bought ${creatureName(item.creature)}. Carry it home`);
          },
          (slot) => beltItemPosition(item, slot, this.snapshot.room!.msPerSlot),
        );
        return;
      }
      case "place":
        await this.place(target.pedestalIdx);
        return;
      case "grab": {
        const creature = this.snapshot.bases.get(target.seat)!.state.pedestals[target.pedestalIdx]!;
        await this.act(
          () => seat.grab(target.seat, target.pedestalIdx),
          () => {
            this.options.bus.emit({ type: "grab" });
            this.toast("steal", `You grabbed ${creatureName(creature)}. Get it over your line!`);
          },
          () => ARENA_CONTRACT.bases[target.seat]!.pedestals[target.pedestalIdx]!.px,
        );
        return;
      }
      case "sell": {
        const creature = seat && this.ownCreature(target.pedestalIdx);
        await this.act(
          () => seat.sellToBank(target.pedestalIdx),
          () => {
            this.options.bus.emit({ type: "sell" });
            if (creature) {
              this.toast("info", `Sold ${creatureName(creature)} for ${bankValue(creature)} cash`);
            }
          },
        );
        return;
      }
      case "deposit":
        await this.deposit();
        return;
      case "drop":
        if (Date.now() - this.carryingSince < DROP_GUARD_MS) return;
        await this.act(
          () => seat.drop(),
          () => this.toast("info", "You let it go"),
        );
    }
  }

  async tag(): Promise<void> {
    const at = this.position;
    const { seat } = this;
    if (!seat || !at || this.localSeat === null) return;
    const thief = tagTarget(this.snapshot, this.localSeat, at);
    if (thief === null) {
      this.refuse(this.isBeingRobbed() ? "Get closer to the thief" : "Nobody has your creature");
      return;
    }
    await this.act(
      () => seat.tag(thief),
      () => {
        this.toast("info", `You tagged ${seatName(thief)}. It's back home`);
      },
      () => this.tracks.get(thief)?.ahead(ACTION_DELAY_MS) ?? null,
    );
  }

  async lockDoor(): Promise<void> {
    const { seat } = this;
    if (!seat || this.locking) return;
    if (this.busy) {
      this.lockPressedAt = Date.now();
      return;
    }
    this.locking = true;
    try {
      await this.act(
        () => seat.lockDoor(),
        () => {
          this.toast("info", `Door locked for ${DOOR_LOCK_DURATION_MS / 1000} s`);
        },
        null,
      );
    } finally {
      this.locking = false;
    }
  }

  /** Locks the door if the player asked for it during the action that just ended. */
  private lockIfAsked(): void {
    const { seat, lockPressedAt } = this;
    this.lockPressedAt = null;
    if (!seat || lockPressedAt === null || this.closed || this.rang) return;
    const { clock } = this.feed;
    const base = this.snapshot.bases.get(this.localSeat!)?.state;
    if (Date.now() - lockPressedAt > LOCK_PRESS_MAX_AGE_MS) {
      this.refuse("Your door isn't locked. Try again");
    } else if (clock.msUntil(seat.state.stunnedUntilSlot.toNumber()) > 0) {
      this.refuse(REJECTION_TEXT.Stunned!);
    } else if (base && clock.msUntil(base.lockReadySlot.toNumber()) > 0) {
      this.refuse(REJECTION_TEXT.LockRecharging!);
    } else {
      void this.lockDoor();
    }
  }

  async buyInsurance(): Promise<void> {
    const at = this.position;
    const { seat } = this;
    if (!seat || !at || this.localSeat === null) return;
    const pedestal = insuranceTarget(this.snapshot, this.localSeat, at, this.feed.clock.now());
    if (pedestal === null) {
      this.refuse("Insure a creature from inside your own base");
      return;
    }
    const creature = this.ownCreature(pedestal);
    await this.act(
      () => seat.buyInsurance(pedestal),
      () => {
        if (creature) this.toast("info", `${creatureName(creature)} is insured`);
      },
    );
  }

  private async deposit(): Promise<void> {
    const { seat } = this;
    const carrying = seat?.state.carrying;
    if (!seat || !carrying || this.localSeat === null || this.depositing) return;
    this.depositing = true;
    const { creature } = carrying;
    const base = this.snapshot.bases.get(this.localSeat)!;
    const victim = this.snapshot.bases.get(carrying.fromBase);
    const committed = [base, victim].every(
      (side) => side !== undefined && side.state.commitCount < MAX_SPONSORED_COMMITS,
    );
    try {
      // Not awaited: the thief can still be tagged until the deposit lands.
      const before = committed ? this.latestL1Signature(base.address) : null;
      await this.act(
        () => seat.deposit(),
        () => {
          this.steals += 1;
          const when = committed ? "Writing it to Solana…" : "Solana gets it at the bell";
          this.toast("steal", `${creatureName(creature)} is yours. ${when}`);
          if (before) void this.celebrate(base.address, before, bankValue(creature));
          else this.options.bus.emit({ type: "stealSuccess", value: bankValue(creature) });
        },
      );
    } finally {
      this.depositing = false;
    }
  }

  /** Shows the steal with its L1 transaction, or without a link when it reaches L1 later. */
  private async celebrate(
    base: PublicKey,
    previous: Promise<string | null>,
    value: number,
  ): Promise<void> {
    const deadline = Date.now() + L1_COMMIT_TIMEOUT_MS;
    const before = await previous;
    let explorerUrl: string | undefined;
    while (!explorerUrl && Date.now() < deadline && !this.closed) {
      await new Promise((resolve) => setTimeout(resolve, L1_COMMIT_POLL_MS));
      const signature = await this.latestL1Signature(base);
      if (signature && signature !== before) {
        explorerUrl = this.options.explorerTxUrl(signature) ?? undefined;
      }
    }
    this.options.bus.emit({ type: "stealSuccess", value, explorerUrl });
  }

  private async latestL1Signature(address: PublicKey): Promise<string | null> {
    try {
      const [latest] = await this.feed.client.connections.withL1Fallback((connection) =>
        connection.getSignaturesForAddress(address, { limit: 1 }),
      );
      return latest?.signature ?? null;
    } catch {
      return null;
    }
  }

  /**
   * `target` says where the thing to reach will be at a slot. Without it the last steps land first,
   * and with null it doesn't matter where the player is.
   */
  private async act(
    send: () => Promise<string>,
    onDone: () => void,
    target?: ((slot: number) => PointPx | null) | null,
  ): Promise<void> {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      if (target === undefined) {
        await this.settleSteps();
      } else if (target) {
        const outcome = await this.reach(target);
        if (outcome === "missed") this.refuse(REJECTION_TEXT.NotInRange!);
        if (outcome !== "reached") return;
      }
      await send();
      if (!this.closed) onDone();
    } catch (error) {
      if (this.closed) return;
      const name = error instanceof SnatchersProgramError ? error.errorName : undefined;
      if (!name) this.options.onError?.(error);
      this.refuse((name && REJECTION_TEXT[name]) ?? "That didn't go through. Try again");
    } finally {
      this.busy = false;
      this.lockIfAsked();
    }
  }

  /** The program checks range from the confirmed position, so let the last steps land first. */
  private async settleSteps(): Promise<void> {
    const deadline = Date.now() + 400;
    while (Date.now() < deadline) {
      const at = this.position;
      const state = this.seat?.state;
      if (!at || !state || Math.hypot(at.x - state.x, at.y - state.y) <= 3) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /**
   * The chain sees the player some steps back and the target a moment later, so running past a
   * creature needs the right moment: when the steps that were sent have reached it. "missed" when that
   * moment never came, "dropped" when the round ended or a door lock can't wait.
   */
  private async reach(
    target: (slot: number) => PointPx | null,
  ): Promise<"reached" | "missed" | "dropped"> {
    const { seat, feed } = this;
    const deadline = Date.now() + REACH_TIMEOUT_MS;
    for (;;) {
      if (this.closed || this.rang || this.lockPressedAt !== null) return "dropped";
      if (Date.now() >= deadline) return "missed";
      const at = this.position;
      const goal = target(feed.clock.now() + ACTION_DELAY_MS / feed.clock.msPerSlot);
      if (!at || !seat || !goal) return "missed";
      const sent = seat.mover.position;
      const leftPx = Math.hypot(at.x - sent.x, at.y - sent.y);
      const share = Math.min(1, LANDING_LEAD_PX / Math.max(1, leftPx));
      const x = sent.x + (at.x - sent.x) * share;
      const y = sent.y + (at.y - sent.y) * share;
      if (Math.hypot(x - goal.x, y - goal.y) <= REACH_PX) return "reached";
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private refuse(reason: string): void {
    this.options.bus.emit({ type: "actionRejected" });
    this.toast("info", reason);
  }

  private toast(kind: HudToastKind, text: string): void {
    const now = Date.now();
    const others = this.toasts.filter((toast) => toast.until > now && toast.text !== text);
    const toast = { id: `live-${++this.toastSeq}`, kind, text, until: now + TOAST_MS };
    this.toasts = [toast, ...others].slice(0, MAX_TOASTS);
  }

  // ---- Chain updates ----------------------------------------------------------------------------

  private apply(next: RoomSnapshot, previous: RoomSnapshot | null): void {
    for (const player of next.players.values()) this.track(player.seatIndex, player.state);
    if (previous) {
      const slot = this.feed.clock.now();
      for (const event of roundEvents(previous, next, this.localSeat, slot)) {
        this.options.bus.emit(event);
      }
      this.report(previous, next);
    }
    this.storeOnArrival();
    if (!this.rang && next.room && getRoomStateName(next.room.state) !== "running") {
      this.rang = true;
      this.seat?.stop();
      this.options.bus.emit({ type: "bell" });
      this.options.onBell?.();
    }
  }

  private track(seat: number, state: PointPx): void {
    if (seat === this.localSeat) return;
    let track = this.tracks.get(seat);
    if (!track) this.tracks.set(seat, (track = new RemoteTrack()));
    track.push(Date.now(), state.x, state.y);
  }

  private report(previous: RoomSnapshot, next: RoomSnapshot): void {
    if (this.localSeat === null) return;
    const before = previous.players.get(this.localSeat)?.state;
    const after = next.players.get(this.localSeat)?.state;
    if (!before?.carrying && after?.carrying) this.carryingSince = Date.now();
    if (before && after?.stunnedUntilSlot.gt(before.stunnedUntilSlot)) {
      this.toast("stolen", "Tagged! The creature went back");
    }

    const mine = previous.bases.get(this.localSeat)?.state.pedestals ?? [];
    const now = next.bases.get(this.localSeat)?.state.pedestals ?? [];
    for (const [index, creature] of mine.entries()) {
      if (!creature || now[index]) continue;
      const id = creature.id.toString();
      for (const { seatIndex, state } of next.players.values()) {
        if (seatIndex === this.localSeat) continue;
        if (state.carrying?.creature.id.toString() !== id) continue;
        this.toast("stolen", `${seatName(seatIndex)} grabbed your ${creatureName(creature)}`);
      }
    }
    for (const [seat, { state }] of next.bases) {
      if (seat === this.localSeat) continue;
      const had = previous.bases.get(seat)?.state.pedestals ?? [];
      for (const [index, creature] of state.pedestals.entries()) {
        if (!creature || had[index] || !creature.stealCount) continue;
        const carried: Carried | null | undefined = previous.players.get(seat)?.state.carrying;
        if (carried?.fromBase !== this.localSeat) continue;
        this.toast("stolen", `${seatName(seat)} got away with your ${creatureName(creature)}`);
      }
    }
  }

  /** Carrying a creature over the own line stores it. Nobody should have to press E at home. */
  private storeOnArrival(): void {
    const { seat, localSeat } = this;
    if (!seat || localSeat === null || this.depositing || this.busy) return;
    const { state } = seat;
    if (!state.carrying || !isInsideBase(state, ARENA_CONTRACT.bases[localSeat]!)) return;
    const { kind, creature } = state.carrying;
    const isStolen = getCarryKindName(kind) === "stolen";
    if (isStolen && !state.depositCrossingCreatureId?.eq(creature.id)) return;

    const now = Date.now();
    const pedestal = freePedestal(this.snapshot, localSeat, state);
    if (pedestal === null) {
      const id = creature.id.toString();
      if (this.fullFor !== id) this.refuse("No free pedestal. Sell one first");
      this.fullFor = id;
      return;
    }
    if (now < this.nextStoreAt) return;
    this.nextStoreAt = now + STORE_RETRY_MS;
    void (isStolen ? this.deposit() : this.place(pedestal));
  }

  private async place(pedestalIdx: number): Promise<void> {
    await this.act(
      () => this.seat!.place(pedestalIdx),
      () => {
        this.options.bus.emit({ type: "place" });
      },
    );
  }

  private isBeingRobbed(): boolean {
    if (this.localSeat === null) return false;
    return [...this.snapshot.players.values()].some(
      ({ state }) =>
        state.carrying !== null &&
        getCarryKindName(state.carrying.kind) === "stolen" &&
        state.carrying.fromBase === this.localSeat,
    );
  }

  private ownCreature(pedestal: number): CreatureRec | null {
    if (this.localSeat === null) return null;
    return this.snapshot.bases.get(this.localSeat)?.state.pedestals[pedestal] ?? null;
  }

  // ---- Every frame ------------------------------------------------------------------------------

  private walk(input: MoveVector, deltaMs: number, nowMs: number): void {
    const { movement, seat } = this;
    if (!movement || !seat || this.rang) return;
    const before = movement.getPosition();
    movement.step(input, deltaMs, { ...seat.moveContext(), playerBaseIndex: this.localSeat });
    const { x, y } = movement.getPosition();
    if (x !== before.x || y !== before.y) {
      this.distancePx += Math.hypot(x - before.x, y - before.y);
      seat.mover.push(x, y);
    }

    const { state } = seat;
    if (Math.hypot(x - state.x, y - state.y) <= MAX_DRIFT_PX) {
      this.driftSince = null;
    } else if (this.driftSince === null) {
      this.driftSince = nowMs;
    } else if (nowMs - this.driftSince > MAX_DRIFT_MS) {
      this.returnToConfirmed();
    }
  }

  private returnToConfirmed(): void {
    if (!this.seat || !this.movement) return;
    const { x, y } = this.seat.state;
    this.driftSince = null;
    this.movement.setPosition(x, y);
    this.seat.mover.reset(x, y);
  }

  private countDown(nowMs: number): void {
    const { room } = this.snapshot;
    if (!room || this.rang) return;
    const secondsLeft = Math.ceil(this.feed.clock.msUntil(room.endSlot.toNumber(), nowMs) / 1000);
    if (secondsLeft >= 1 && secondsLeft < this.bellSecond) {
      this.bellSecond = secondsLeft;
      this.options.bus.emit({ type: "bellSoon", secondsLeft });
    }
    if (secondsLeft <= 0) this.ringLateBell(nowMs);
    else this.nextBellAttemptAt = null;
    for (const [seat, { state }] of this.snapshot.bases) {
      const left = this.feed.clock.msUntil(state.lockUntilSlot.toNumber(), nowMs);
      const phase = this.lockPhase.get(seat);
      if (left <= 0) {
        if (phase) this.options.bus.emit({ type: "lockEnded", seat });
        this.lockPhase.delete(seat);
      } else if (left > LOCK_COUNTDOWN_THRESHOLD_MS) {
        this.lockPhase.set(seat, "locked");
      } else if (phase !== "ending") {
        this.lockPhase.set(seat, "ending");
        this.options.bus.emit({ type: "lockEnding", seat });
      }
    }
  }

  /** Ends a round whose crank stopped. Without it the round would hang at 0:00 for everybody. */
  private ringLateBell(nowMs: number): void {
    const { signer, client, onError } = this.options;
    const { room, roomAddress } = this.snapshot;
    if (!signer || !room || this.localSeat === null || this.closed) return;
    // Seats take turns, so usually one page sends it.
    this.nextBellAttemptAt ??= nowMs + LATE_BELL_MS + this.localSeat * 500;
    if (nowMs < this.nextBellAttemptAt) return;
    this.nextBellAttemptAt = nowMs + LATE_BELL_MS;
    const endRound = buildEndRoundIx({
      payer: signer.publicKey,
      room: roomAddress,
      seatAccounts: getSeatAccounts(roomAddress, room),
      crankScheduled: room.crankScheduled,
    });
    const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: BELL_COMPUTE_UNITS });
    client.sendAndConfirmEr(signer, [budget, endRound]).catch((error: unknown) => onError?.(error));
  }

  private poses(nowMs: number): Map<number, PlayerRenderState> {
    const poses = new Map<number, PlayerRenderState>();
    const slot = this.feed.clock.now(nowMs);
    for (const { seatIndex, state } of this.snapshot.players.values()) {
      const local = seatIndex === this.localSeat ? this.movement?.getState() : undefined;
      const pose = local ?? this.tracks.get(seatIndex)?.pose(nowMs);
      poses.set(seatIndex, {
        id: `seat-${seatIndex}`,
        name: seatName(seatIndex),
        baseIndex: seatIndex,
        x: pose?.x ?? state.x,
        y: pose?.y ?? state.y,
        facingX: pose?.facingX,
        facingY: pose?.facingY,
        isLocal: seatIndex === this.localSeat,
        carrying: state.carrying !== null,
        stunned: state.stunnedUntilSlot.toNumber() > slot,
      });
    }
    return poses;
  }

  private renderPlayers(nowMs: number): PlayerRenderState[] {
    return [...this.poses(nowMs).values()];
  }

  private renderBases(nowMs: number): BaseRenderState[] {
    const { clock } = this.feed;
    return ARENA_CONTRACT.bases.map(({ index }) => {
      const base = this.snapshot.bases.get(index)?.state;
      return {
        baseIndex: index,
        active: base !== undefined,
        lockRemainingMs: base ? clock.msUntil(base.lockUntilSlot.toNumber(), nowMs) : 0,
        lockDurationMs: DOOR_LOCK_DURATION_MS,
        occupiedPedestals: base?.pedestals.flatMap((item, pedestal) => (item ? [pedestal] : [])),
        insuredPedestals: base?.insuredUntilSlot.flatMap((until, pedestal) =>
          clock.msUntil(until.toNumber(), nowMs) > 0 ? [pedestal] : [],
        ),
      };
    });
  }

  private renderCreatures(nowMs: number): CreatureRenderState[] {
    const { room, bases, players } = this.snapshot;
    const creatures: CreatureRenderState[] = [];
    const add = (
      placement: CreatureRenderState["placement"],
      creature: CreatureRec,
      at: PointPx,
      ageMs?: number,
    ) => {
      creatures.push({
        id: `${placement}-${creature.id.toString()}`,
        placement,
        speciesId: creature.species as SpeciesId,
        rarityId: creature.rarity as RarityId,
        mutationId: creature.mutation as MutationId,
        price: creature.price,
        x: at.x,
        y: at.y,
        ageMs,
      });
    };
    if (room) {
      const slot = this.feed.clock.now(nowMs);
      for (const item of room.conveyor) {
        const at = item && beltItemPosition(item, slot, room.msPerSlot);
        if (at) {
          add("belt", item.creature, at, (slot - item.spawnSlot.toNumber()) * room.msPerSlot);
        }
      }
    }
    for (const { seatIndex, state } of bases.values()) {
      for (const [index, creature] of state.pedestals.entries()) {
        if (creature) {
          add("pedestal", creature, ARENA_CONTRACT.bases[seatIndex]!.pedestals[index]!.px);
        }
      }
    }
    const poses = this.poses(nowMs);
    for (const { seatIndex, state } of players.values()) {
      const pose = poses.get(seatIndex);
      if (state.carrying && pose) add("carried", state.carrying.creature, pose);
    }
    return creatures;
  }
}
