import type { Page } from "@playwright/test";
import { findPath } from "../../apps/bots/dist/brain/index.js";
import {
  beltItemPosition,
  getRoomStateName,
  stolenFromSeat,
  type CreatureRec,
  type PlayerStateAccount,
  type RoundFeed,
} from "../../packages/sdk/dist/index.js";
import {
  ARENA_CONTRACT,
  CARRYING_SPEED_PX_PER_SEC,
  BASE_SPEED_PX_PER_SEC,
  TAG_RANGE_PX,
  createLocalMovementState,
  isInsideBase,
  stepLocalMovement,
  type LocalMovementState,
  type MoveValidationContext,
  type PointPx,
} from "../../packages/shared/dist/index.js";
import { creatureLabel, sleep } from "./chain.ts";

const SIMULATION_STEP_MS = 16;
/** Confirmed steps are 0.2 to 0.6 s old, so they are compared with where the player was then. */
const TRAIL_MS = 1_500;
/** The chain may put the player this far from the simulated trail before the pilot gives in. */
const MAX_DRIFT_PX = 32;
const MAX_DRIFT_MS = 500;
/** Standing this long, the player is where the chain says. */
const REST_MS = 900;
const CONTROL_INTERVAL_MS = 25;
const REPLAN_MS = 400;
const STUCK_MS = 900;
/** Ignore an axis closer than this, so the player doesn't shake around its target. */
const AXIS_DEADZONE_PX = 5;
/** tan(22.5°): beyond it one of the 8 key directions fits better than the diagonal. */
const DIAGONAL_RATIO = 0.4142;
/** An action reaches the chain about this long after the key press. */
const ACTION_LAG_MS = 200;
/** How far from the middle of the belt the pilot waits for creatures. */
const BELT_STATION_OFFSET_PX = 72;

const KEYS = { left: "KeyA", right: "KeyD", up: "KeyW", down: "KeyS" } as const;
type Direction = keyof typeof KEYS;

interface Leg {
  readonly at: number;
  readonly x: number;
  readonly y: number;
}

export interface PilotOptions {
  readonly page: Page;
  readonly feed: RoundFeed;
  readonly seat: number;
  readonly log?: (message: string) => void;
}

export interface WalkOptions {
  /** How close is close enough. */
  readonly within?: number;
  readonly timeoutMs?: number;
  /** For a moving goal: never arrive, only `until` or the timeout ends the walk. */
  readonly follow?: boolean;
  /** Checked all the time. The walk ends early when it returns true. */
  readonly until?: () => boolean;
}

export interface BuyOptions {
  /** Defaults to all the cash the player has. */
  readonly maxPrice?: number;
  readonly minPrice?: number;
  readonly timeoutMs?: number;
  readonly until?: () => boolean;
}

export class PilotError extends Error {
  override readonly name = "PilotError";
}

const distance = (a: PointPx, b: PointPx) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Plays one seat through the browser with real key presses, like a player who watches the screen.
 * Its eyes are the public room accounts on the rollup: it signs nothing and touches no game code.
 */
export class Pilot {
  readonly page: Page;
  readonly feed: RoundFeed;
  readonly seat: number;
  private readonly log: (message: string) => void;
  private readonly held = new Set<Direction>();
  private legs: Leg[] = [{ at: 0, x: 0, y: 0 }];
  private confirmed: PointPx;
  /** Where the player is on screen, simulated from the held keys with the game's own movement. */
  private local: LocalMovementState;
  private localAt = Date.now();
  private trail: (PointPx & { readonly at: number })[] = [];
  private driftSince: number | null = null;
  private readonly unsubscribe: () => void;

  constructor({ page, feed, seat, log }: PilotOptions) {
    this.page = page;
    this.feed = feed;
    this.seat = seat;
    this.log = log ?? (() => undefined);
    this.confirmed = { x: this.me.x, y: this.me.y };
    this.local = createLocalMovementState(this.me.x, this.me.y);
    this.unsubscribe = feed.onUpdate(() => {
      const { x, y } = this.me;
      if (x === this.confirmed.x && y === this.confirmed.y) return;
      this.confirmed = { x, y };
      this.reconcile();
    });
  }

  async dispose(): Promise<void> {
    this.unsubscribe();
    if (!this.page.isClosed()) await this.stand();
  }

  // ---- What the player sees ---------------------------------------------------------------------

  get me(): PlayerStateAccount {
    const player = this.feed.snapshot.players.get(this.seat);
    if (!player) throw new PilotError(`Seat ${this.seat} is not in this room`);
    return player.state;
  }

  get home() {
    return ARENA_CONTRACT.bases[this.seat]!;
  }

  /** Whole cash units. */
  get cash(): number {
    return Number(this.me.cash.toString()) / 1000;
  }

  get owned(): CreatureRec[] {
    const pedestals = this.feed.snapshot.bases.get(this.seat)?.state.pedestals ?? [];
    return pedestals.filter((creature) => creature !== null);
  }

  get incomePerSec(): number {
    return this.owned.reduce((sum, creature) => sum + creature.incomeMilli, 0) / 1000;
  }

  get isRunning(): boolean {
    const { room } = this.feed.snapshot;
    return room !== null && getRoomStateName(room.state) === "running";
  }

  get msLeft(): number {
    const { room } = this.feed.snapshot;
    return room && this.isRunning ? this.feed.clock.msUntil(room.endSlot.toNumber()) : 0;
  }

  /** Seat of a rival who is carrying one of this player's creatures away, or null. */
  get robber(): number | null {
    for (const { seatIndex, state } of this.feed.snapshot.players.values()) {
      if (seatIndex !== this.seat && stolenFromSeat(state) === this.seat) return seatIndex;
    }
    return null;
  }

  lockMs(seat: number): number {
    const base = this.feed.snapshot.bases.get(seat)?.state;
    return base ? this.feed.clock.msUntil(base.lockUntilSlot.toNumber()) : 0;
  }

  get canLock(): boolean {
    const base = this.feed.snapshot.bases.get(this.seat)?.state;
    return base !== undefined && this.feed.clock.msUntil(base.lockReadySlot.toNumber()) === 0;
  }

  /** Where the player is on screen now, a few steps ahead of the chain. */
  position(): PointPx {
    this.simulate();
    const leg = this.legs.at(-1)!;
    if (leg.x === 0 && leg.y === 0 && Date.now() - leg.at > REST_MS) this.accept();
    return { x: this.local.x, y: this.local.y };
  }

  private simulate(): void {
    const now = Date.now();
    const context = this.moveContext();
    for (const [index, leg] of this.legs.entries()) {
      const end = Math.min(this.legs[index + 1]?.at ?? now, now);
      while (this.localAt < end && end > leg.at) {
        const ms = Math.min(SIMULATION_STEP_MS, end - this.localAt);
        this.local = stepLocalMovement(this.local, leg, ms, context).state;
        this.localAt += ms;
        this.trail.push({ at: this.localAt, x: this.local.x, y: this.local.y });
      }
    }
    while (this.trail.length > 0 && this.trail[0]!.at < now - TRAIL_MS) this.trail.shift();
  }

  /** Takes a confirmed step that doesn't lie on the simulated trail as a correction. */
  private reconcile(): void {
    this.simulate();
    const nearest = this.trail.reduce<PointPx | null>(
      (best, point) =>
        !best || distance(point, this.confirmed) < distance(best, this.confirmed) ? point : best,
      null,
    );
    if (!nearest || distance(nearest, this.confirmed) <= MAX_DRIFT_PX) {
      this.driftSince = null;
    } else if (this.driftSince === null) {
      this.driftSince = Date.now();
    } else if (Date.now() - this.driftSince > MAX_DRIFT_MS) {
      this.accept();
    }
  }

  private accept(): void {
    this.driftSince = null;
    if (distance(this.local, this.confirmed) < 1) return;
    this.local = createLocalMovementState(this.confirmed.x, this.confirmed.y);
    this.trail = [];
  }

  /** The messages the game shows right now, for the log. */
  async readToasts(): Promise<string> {
    const stack = this.page.getByTestId("hud-toast-stack");
    const text = await stack.innerText({ timeout: 500 }).catch(() => "");
    return text.replaceAll(/\s*\n\s*/g, " / ").trim() || "no message";
  }

  // ---- Walking ----------------------------------------------------------------------------------

  /** Walks around walls and locked doors. Returns false when `until` ended the walk. */
  async walkTo(goal: PointPx | (() => PointPx), options: WalkOptions = {}): Promise<boolean> {
    const { within = 12, timeoutMs = 20_000, follow = false, until } = options;
    const target = typeof goal === "function" ? goal : () => goal;
    const deadline = Date.now() + timeoutMs;
    let route: PointPx[] = [];
    let plannedAt = 0;
    let last = this.confirmed;
    let progressAt = Date.now();
    try {
      for (;;) {
        if (!this.isRunning || until?.()) return false;
        const now = Date.now();
        const at = this.position();
        const to = target();
        if (now > deadline) {
          throw new PilotError(
            `Couldn't walk to ${to.x},${to.y} in ${timeoutMs} ms. Stopped at ${at.x},${at.y}`,
          );
        }
        if (this.feed.clock.msUntil(this.me.stunnedUntilSlot.toNumber()) > 0) {
          await this.stand();
          progressAt = now;
          await sleep(50);
          continue;
        }
        if (distance(at, to) <= within) {
          if (follow) {
            await this.stand();
            await sleep(CONTROL_INTERVAL_MS);
            progressAt = now;
            continue;
          }
          await this.settle();
          if (distance(this.confirmed, target()) <= within + 4) return true;
          progressAt = Date.now();
          continue;
        }

        if (distance(last, this.confirmed) > 6) {
          last = this.confirmed;
          progressAt = now;
        }
        const isStuck = now - progressAt > STUCK_MS;
        if (isStuck || now - plannedAt > REPLAN_MS) {
          route = this.plan(at, to, isStuck);
          plannedAt = isStuck ? now + STUCK_MS : now;
          if (isStuck) progressAt = now;
        }
        while (route.length > 1 && distance(at, route[0]!) < 14) route.shift();
        await this.steer(at, route[0] ?? to);
        await sleep(CONTROL_INTERVAL_MS);
      }
    } finally {
      await this.stand();
    }
  }

  /** Releases every movement key. */
  async stand(): Promise<void> {
    await this.hold(new Set());
  }

  /** Stops and waits until the chain knows where the player stands. */
  async settle(): Promise<void> {
    await this.stand();
    const deadline = Date.now() + REST_MS;
    while (distance(this.position(), this.confirmed) > 3 && Date.now() < deadline) await sleep(20);
  }

  private plan(from: PointPx, to: PointPx, everyTile: boolean): PointPx[] {
    const { bases } = this.feed.snapshot;
    const blockedBases = ARENA_CONTRACT.bases
      .filter(({ index }) => index !== this.seat)
      .filter(({ index }) => !bases.has(index) || this.lockMs(index) > 0)
      .map(({ index }) => index);
    const path = findPath(from, to, { blockedBases, smooth: !everyTile });
    // The path runs through tile centers. The last one is replaced by the real target, and the
    // first one only matters when the player is caught on a corner.
    return path ? [...path.waypoints.slice(everyTile ? 0 : 1, -1), to] : [to];
  }

  private async steer(from: PointPx, to: PointPx): Promise<void> {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const [ax, ay] = [Math.abs(dx), Math.abs(dy)];
    const next = new Set<Direction>();
    if (ax > AXIS_DEADZONE_PX && ax > ay * DIAGONAL_RATIO) next.add(dx < 0 ? "left" : "right");
    if (ay > AXIS_DEADZONE_PX && ay > ax * DIAGONAL_RATIO) next.add(dy < 0 ? "up" : "down");
    await this.hold(next);
  }

  private async hold(next: ReadonlySet<Direction>): Promise<void> {
    const up = [...this.held].filter((direction) => !next.has(direction));
    const down = [...next].filter((direction) => !this.held.has(direction));
    if (up.length === 0 && down.length === 0) return;
    await Promise.all([
      ...up.map((direction) => this.page.keyboard.up(KEYS[direction])),
      ...down.map((direction) => this.page.keyboard.down(KEYS[direction])),
    ]);
    for (const direction of up) this.held.delete(direction);
    for (const direction of down) this.held.add(direction);
    const at = Date.now();
    const x = Number(this.held.has("right")) - Number(this.held.has("left"));
    const y = Number(this.held.has("down")) - Number(this.held.has("up"));
    this.legs.push({ at, x, y });
    const cutoff = at - 5_000;
    while (this.legs.length > 1 && this.legs[1]!.at < cutoff) this.legs.shift();
  }

  private moveContext(): MoveValidationContext {
    const { bases } = this.feed.snapshot;
    return {
      playerBaseIndex: this.seat,
      carrying: this.me.carrying !== null,
      nowSlot: this.feed.clock.now(),
      bases: ARENA_CONTRACT.bases.map(({ index }) => ({
        baseIndex: index,
        active: bases.has(index),
        lockUntilSlot: bases.get(index)?.state.lockUntilSlot.toNumber() ?? 0,
      })),
    };
  }

  // ---- Actions ----------------------------------------------------------------------------------

  /**
   * Stands still at the belt, near the middle where creatures come out, and presses E when one that
   * the player can afford comes close. Returns it, or null when time ran out or `until` said stop.
   */
  async buy(options: BuyOptions = {}): Promise<CreatureRec | null> {
    const { minPrice = 0, timeoutMs = 45_000, until } = options;
    const { belt } = ARENA_CONTRACT;
    const side = this.home.spawn.x <= belt.spawnPx.x ? -1 : 1;
    const station = { x: belt.spawnPx.x + side * BELT_STATION_OFFSET_PX, y: belt.spawnPx.y };
    const deadline = Date.now() + timeoutMs;
    const isOver = () => Date.now() > deadline || (until?.() ?? false);
    if (!(await this.walkTo(station, { until: isOver }))) return null;

    while (this.isRunning && !isOver()) {
      const maxPrice = Math.min(this.cash, options.maxPrice ?? Infinity);
      const item = this.creatureInReach(minPrice, maxPrice);
      if (!item) {
        await sleep(20);
        continue;
      }
      await this.page.keyboard.press("KeyE");
      const bought = await this.waitFor(() => this.me.carrying?.creature ?? null, 1_500);
      if (bought) {
        this.log(`bought ${creatureLabel(bought)} for ${bought.price}`);
        return bought;
      }
      this.log(`missed ${creatureLabel(item)}: ${await this.readToasts()}`);
    }
    return null;
  }

  /** The nearest creature on the belt, if it stays in reach until the key press has landed. */
  private creatureInReach(minPrice: number, maxPrice: number): CreatureRec | null {
    const { room } = this.feed.snapshot;
    if (!room) return null;
    const now = this.feed.clock.now();
    const landing = now + ACTION_LAG_MS / room.msPerSlot;
    const near = room.conveyor
      .flatMap((item) => {
        const at = item && beltItemPosition(item, now, room.msPerSlot);
        const later = item && beltItemPosition(item, landing, room.msPerSlot);
        return at && later ? [{ item, px: distance(this.confirmed, at), later }] : [];
      })
      .sort((a, b) => a.px - b.px)[0];
    // The game always takes the nearest creature, so the wrong one there means: wait.
    if (!near || near.px > 32 || distance(this.confirmed, near.later) > 26) return null;
    const { price } = near.item.creature;
    return price >= minPrice && price <= maxPrice ? near.item.creature : null;
  }

  /**
   * Carries what the player holds over the home line and waits until it stands on a pedestal.
   * Returns null when the player lost it on the way.
   */
  async place(): Promise<CreatureRec | null> {
    const carrying = this.me.carrying;
    if (!carrying) return null;
    const id = carrying.creature.id;
    const stored = () => this.owned.find((creature) => creature.id.eq(id)) ?? null;
    const isDone = () => this.me.carrying === null || stored() !== null;
    await this.walkTo(this.home.spawn, { until: isDone });
    // The game stores it by itself at home. The key does the same when that didn't work.
    if (!(await this.waitFor(() => isDone(), 2_500)) && this.isRunning) {
      this.log(`not stored on arrival: ${await this.readToasts()}`);
      await this.page.keyboard.press("KeyE");
    }
    // The two accounts can update a moment apart.
    const creature = await this.waitFor(stored, 2_000);
    if (creature) this.log(`placed ${creatureLabel(creature)}`);
    else if (this.isRunning && this.me.carrying) {
      throw new PilotError(`Stood at home and couldn't place ${creatureLabel(carrying.creature)}`);
    } else this.log(`lost ${creatureLabel(carrying.creature)} on the way home`);
    return creature;
  }

  /** Locks the own door from anywhere. Returns false when the lock wasn't ready. */
  async lockDoor(): Promise<boolean> {
    if (!this.canLock) return false;
    await this.page.keyboard.press("KeyQ");
    const isLocked = (await this.waitFor(() => this.lockMs(this.seat) > 0, 2_000)) ?? false;
    this.log(isLocked ? "locked the door" : `door not locked: ${await this.readToasts()}`);
    return isLocked;
  }

  /**
   * Raids a rival: walks in, grabs a creature and runs home with it. Returns the creature once it is
   * on an own pedestal, or null when the raid failed.
   */
  async steal(options: { seat?: number; until?: () => boolean } = {}): Promise<CreatureRec | null> {
    const target = this.raidTarget(options.seat);
    if (!target) return null;
    const { seat, pedestal, creature } = target;
    this.log(`raiding seat ${seat} for ${creatureLabel(creature)}`);
    const spot = ARENA_CONTRACT.bases[seat]!.pedestals[pedestal]!.px;
    const isGone = () => {
      const now = this.feed.snapshot.bases.get(seat)?.state.pedestals[pedestal];
      const isInside = isInsideBase(this.position(), ARENA_CONTRACT.bases[seat]!);
      return !now?.id.eq(creature.id) || (!isInside && this.lockMs(seat) > 0);
    };
    const until = () => isGone() || (options.until?.() ?? false);
    if (!(await this.walkTo(spot, { within: 16, until }))) {
      this.log("gave up the raid");
      return null;
    }
    await this.page.keyboard.press("KeyE");
    const grabbed = await this.waitFor(() => this.me.carrying?.creature ?? null, 1_500);
    if (!grabbed) {
      this.log(`couldn't grab it: ${await this.readToasts()}`);
      return null;
    }
    this.log(`grabbed ${creatureLabel(grabbed)}`);
    return this.place();
  }

  /** The best creature for its distance in a base that is open and will be when the player arrives. */
  private raidTarget(only?: number) {
    const at = this.position();
    const options = [...this.feed.snapshot.bases].flatMap(([seat, { state }]) => {
      if (seat === this.seat || (only !== undefined && seat !== only)) return [];
      if (this.lockMs(seat) > 0) return [];
      return state.pedestals.flatMap((creature, pedestal) => {
        if (!creature) return [];
        const spot = ARENA_CONTRACT.bases[seat]!.pedestals[pedestal]!.px;
        const trip = this.pathLength(at, spot) + this.pathLength(spot, this.home.spawn);
        return [{ seat, pedestal, creature, score: creature.incomeMilli / (trip + 400) }];
      });
    });
    return options.sort((a, b) => b.score - a.score)[0] ?? null;
  }

  /**
   * Cuts off a rival who runs with one of this player's creatures and tags them. Returns true when
   * the creature is back, false when the thief got home.
   */
  async chase(): Promise<boolean> {
    const thief = this.robber;
    if (thief === null) return false;
    const stolen = this.feed.snapshot.players.get(thief)!.state.carrying!.creature;
    this.log(`seat ${thief} runs with ${creatureLabel(stolen)}`);
    let pressedAt = 0;
    const isOver = () => {
      if (this.robber !== thief) return true;
      const { state } = this.feed.snapshot.players.get(thief)!;
      if (distance(this.position(), state) < TAG_RANGE_PX - 6 && Date.now() - pressedAt > 300) {
        pressedAt = Date.now();
        void this.page.keyboard.press("Space").catch(() => undefined);
      }
      return false;
    };
    await this.walkTo(() => this.interceptPoint(thief), { follow: true, until: isOver }).catch(
      (error: unknown) => {
        if (!(error instanceof PilotError)) throw error;
      },
    );
    const isBack = await this.waitFor(
      () => this.owned.some((creature) => creature.id.eq(stolen.id)),
      1_000,
    );
    this.log(isBack ? `got ${creatureLabel(stolen)} back` : `lost ${creatureLabel(stolen)}`);
    return isBack ?? false;
  }

  /** The first point on the thief's way home that the player reaches before the thief. */
  private interceptPoint(thief: number): PointPx {
    const { state } = this.feed.snapshot.players.get(thief)!;
    const { door } = ARENA_CONTRACT.bases[thief]!;
    const goal = { x: (door.line.x1 + door.line.x2) / 2, y: door.line.y1 };
    const route = findPath(state, goal)?.waypoints.slice(1) ?? [];
    const at = this.position();
    let from: PointPx = state;
    let travelled = 0;
    for (const to of [...route, goal]) {
      const length = distance(from, to);
      for (let px = 0; px < length; px += 16) {
        const point = {
          x: Math.round(from.x + ((to.x - from.x) * px) / length),
          y: Math.round(from.y + ((to.y - from.y) * px) / length),
        };
        const thiefSec = (travelled + px) / CARRYING_SPEED_PX_PER_SEC;
        if (distance(at, point) / BASE_SPEED_PX_PER_SEC <= thiefSec) return point;
      }
      travelled += length;
      from = to;
    }
    return goal;
  }

  private pathLength(from: PointPx, to: PointPx): number {
    return findPath(from, to)?.distancePx ?? Infinity;
  }

  /** The first truthy value of `read`, or null when the time or the round is over. */
  private async waitFor<T>(read: () => T | null | false, timeoutMs: number): Promise<T | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > deadline) return null;
      await sleep(20);
    }
  }
}

