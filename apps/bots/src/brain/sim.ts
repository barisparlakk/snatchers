import {
  ARENA_CONTRACT,
  CLIENT_SEND_RATE_HZ,
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_RIDE_DURATION_SLOTS,
  CONVEYOR_SPAWN_INTERVAL_SLOTS,
  DOOR_LOCK_DURATION_SLOTS,
  DOOR_LOCK_RECHARGE_SLOTS,
  ER_SLOT_TIME_MS,
  INCOME_SETTLE_INTERVAL_SLOTS,
  INSURANCE_COST,
  INSURANCE_DURATION_SLOTS,
  INSURANCE_PAYOUT_BANK_VALUE_PCT,
  MUTATIONS,
  PEDESTALS_PER_BASE,
  RARITIES,
  ROUND_DURATION_MS,
  SPECIES,
  STARTING_CASH,
  TAG_RANGE_PX,
  TAG_STUN_DURATION_SLOTS,
  calcCreatureBankValue,
  calcCreatureIncomePerSec,
  calcCreaturePrice,
  getMoveWindowSlots,
  isInsideBase,
  msToSlots,
  pruneMoveWindow,
  recordAcceptedMove,
  validateMove,
  type ArenaBase,
  type BaseAccessState,
  type BotDifficulty,
  type MoveWindowEntry,
  type MutationId,
  type PointPx,
  type RarityId,
  type SpeciesId,
} from "shared";
import { createBrain } from "./brain.js";
import {
  createRng,
  type BaseView,
  type BeltItemView,
  type BotBrain,
  type BotIntent,
  type CarriedCreature,
  type CreatureView,
  type PlayerView,
  type Rejection,
  type Rng,
  type ScriptedGuarantees,
  type WorldView,
} from "./types.js";

/** Default interaction radius matching the on-chain buy/grab/tag instructions (`TAG_RANGE_PX = 40`). */
const DEFAULT_WORLD_INTERACT_RANGE_PX = TAG_RANGE_PX;
const CONFINED_BOX_PX = 48;

export interface SimRoundOptions {
  readonly seed: number;
  readonly difficulties?: readonly BotDifficulty[];
  readonly durationSec?: number;
  readonly guaranteesBySeat?: readonly (ScriptedGuarantees | undefined)[];
  readonly isBotBySeat?: readonly boolean[];
  readonly customBrains?: ReadonlyMap<number, BotBrain>;
  readonly beltDirection?: "ltr" | "rtl";
  /** Brain observes world snapshots delayed by N ticks while intents resolve on current state. */
  readonly viewDelayTicks?: number;
  /** World-enforced range for buy, grab, and kiosk insurance (defaults to `TAG_RANGE_PX = 40`). */
  readonly interactRangePx?: number;
}

export interface SeatSimMetrics {
  readonly seat: number;
  readonly difficulty: BotDifficulty;
  readonly cash: number;
  readonly pedestalBankValue: number;
  readonly netWorth: number;
  readonly pedestalCount: number;
  readonly buys: number;
  readonly places: number;
  readonly grabs: number;
  readonly deposits: number;
  readonly steals: number;
  readonly tags: number;
  readonly locks: number;
  readonly insurances: number;
  readonly sales: number;
  readonly drops: number;
  readonly maxStuckTicks: number;
  readonly longestConfinedTicks: number;
  readonly longestIdleStreakTicks: number;
  readonly maxConsecutiveSameRejection: number;
  readonly moveRejections: number;
  readonly nonMoveRejections: number;
}

export interface SimRoundSummary {
  readonly seed: number;
  readonly ticks: number;
  readonly buys: number;
  readonly places: number;
  readonly grabs: number;
  readonly deposits: number;
  readonly steals: number;
  readonly tags: number;
  readonly locks: number;
  readonly insurances: number;
  readonly sales: number;
  readonly drops: number;
  readonly moveAttempts: number;
  readonly moveRejections: number;
  readonly nonMoveRejections: number;
  readonly rejectionsByReason: Readonly<Partial<Record<Rejection, number>>>;
  readonly rejectionsByActionKind: Readonly<Partial<Record<BotIntent["kind"], number>>>;
  readonly maxStuckTicksBySeat: readonly number[];
  readonly longestConfinedTicksBySeat: readonly number[];
  readonly longestIdleStreakTicksBySeat: readonly number[];
  readonly maxConsecutiveSameRejection: number;
  readonly netWorthBySeat: readonly number[];
  readonly perSeat: readonly SeatSimMetrics[];
}

interface SimCreature extends CreatureView {
  readonly species: SpeciesId;
  readonly price: number;
}

interface SimBeltItem {
  readonly creature: SimCreature;
  readonly spawnSlot: number;
  readonly expiresAtSlot: number;
  readonly direction: "ltr" | "rtl";
  readonly startOffsetPx: number;
}

interface SimCarried extends CarriedCreature {
  readonly creature: SimCreature;
  readonly fromPedestal: number;
}

interface SimPlayer {
  readonly seat: number;
  readonly difficulty: BotDifficulty;
  readonly isBot: boolean;
  position: PointPx;
  cash: number;
  carrying: SimCarried | null;
  depositCrossingCreatureId: number | null;
  stunnedUntilSlot: number;
  recentMoves: MoveWindowEntry[];
  // Stuck detector state (non-idle, non-stunned, +/- 2 px)
  anchorPos: PointPx;
  ticksAtAnchor: number;
  maxStuckTicks: number;
  // Confined-box tracking (48x48 px, includes idle ticks, excludes stun)
  nonStunnedPositions: PointPx[];
  currentIdleStreak: number;
  longestIdleStreakTicks: number;
  // Consecutive identical rejected (action + target) tracker
  lastRejectedActionKey: string | null;
  consecutiveSameRejection: number;
  maxConsecutiveSameRejection: number;
  // Counters
  buys: number;
  places: number;
  grabs: number;
  deposits: number;
  steals: number;
  tags: number;
  locks: number;
  insurances: number;
  sales: number;
  drops: number;
  moveRejections: number;
  nonMoveRejections: number;
}

interface SimBase {
  readonly seat: number;
  readonly pedestals: (SimCreature | null)[];
  readonly insuredUntilSlot: number[];
  reservedPedestals: number;
  lockUntilSlot: number;
  lockReadySlot: number;
}

interface WorldSnapshot {
  readonly slot: number;
  readonly players: readonly {
    readonly seat: number;
    readonly position: PointPx;
    readonly cash: number;
    readonly carrying: CarriedCreature | null;
    readonly depositCrossingCreatureId: number | null;
    readonly isBot: boolean;
    readonly stunnedUntilSlot: number;
    readonly recentMoves: readonly MoveWindowEntry[];
  }[];
  readonly bases: readonly BaseView[];
  readonly belt: readonly BeltItemView[];
}

function pickWeighted<T>(
  rng: Rng,
  items: readonly T[],
  getWeight: (item: T) => number,
): T {
  let total = 0;
  for (const item of items) {
    total += getWeight(item);
  }
  let r = rng() * total;
  for (const item of items) {
    r -= getWeight(item);
    if (r <= 0) {
      return item;
    }
  }
  return items[items.length - 1]!;
}

function beltItemPosition(item: SimBeltItem, slot: number): PointPx | null {
  const belt = ARENA_CONTRACT.belt;
  const span = Math.max(1, item.expiresAtSlot - item.spawnSlot);
  const elapsed = Math.max(0, slot - item.spawnSlot);
  const offset =
    item.startOffsetPx + Math.floor((elapsed * belt.lengthPx) / span);
  if (offset >= belt.lengthPx) {
    return null;
  }
  const x =
    item.direction === "ltr"
      ? belt.startPx.x + offset
      : belt.endPx.x - offset;
  return { x, y: belt.startPx.y };
}

function firstFreePedestal(base: SimBase): number | null {
  for (let i = 0; i < base.pedestals.length; i += 1) {
    if (base.pedestals[i] === null && (base.reservedPedestals & (1 << i)) === 0) {
      return i;
    }
  }
  return null;
}

function distSq(a: PointPx, b: PointPx): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * Exact integer port of `crosses_door_inward` from `programs/snatchers/src/instructions/move_player.rs`.
 */
function crossesDoorInward(from: PointPx, to: PointPx, base: ArenaBase): boolean {
  const line = base.door.line;
  const crossesY =
    base.door.inwardNormal.y < 0
      ? from.y > line.y1 && to.y <= line.y1
      : from.y < line.y1 && to.y >= line.y1;
  if (!crossesY) {
    return false;
  }
  const height = Math.abs(from.y - to.y);
  const rise = Math.abs(from.y - line.y1);
  const x = from.x * (height - rise) + to.x * rise;
  return x >= line.x1 * height && x < line.x2 * height;
}

function isInsideAnyBase(pt: PointPx): boolean {
  for (const base of ARENA_CONTRACT.bases) {
    if (isInsideBase(pt, base)) {
      return true;
    }
  }
  return false;
}

function intentActionKey(intent: BotIntent): string {
  switch (intent.kind) {
    case "buy":
      return `buy:${intent.beltItemId}`;
    case "grab":
      return `grab:${intent.seat}:${intent.pedestalIdx}`;
    case "place":
      return `place:${intent.pedestalIdx}`;
    case "deposit":
      return "deposit";
    case "tag":
      return `tag:${intent.carrierSeat}`;
    case "drop":
      return "drop";
    case "lockDoor":
      return "lockDoor";
    case "buyInsurance":
      return `buyInsurance:${intent.pedestalIdx}`;
    case "sellToBank":
      return `sellToBank:${intent.pedestalIdx}`;
    case "move":
      return "move";
    case "idle":
      return "idle";
  }
}

/**
 * Computes the longest contiguous subsequence of non-stunned positions that stays
 * inside any axis-aligned `boxSize x boxSize` px box.
 */
function computeLongestConfinedTicks(
  positions: readonly PointPx[],
  boxSize: number,
): number {
  const n = positions.length;
  if (n === 0) return 0;

  // Monotonic deques storing indices for min/max X and Y in [left, right]
  const minX: number[] = [];
  const maxX: number[] = [];
  const minY: number[] = [];
  const maxY: number[] = [];
  let minXHead = 0;
  let maxXHead = 0;
  let minYHead = 0;
  let maxYHead = 0;

  let left = 0;
  let best = 0;

  for (let right = 0; right < n; right += 1) {
    const pt = positions[right]!;

    while (minX.length > minXHead && positions[minX[minX.length - 1]!]!.x >= pt.x) {
      minX.pop();
    }
    minX.push(right);

    while (maxX.length > maxXHead && positions[maxX[maxX.length - 1]!]!.x <= pt.x) {
      maxX.pop();
    }
    maxX.push(right);

    while (minY.length > minYHead && positions[minY[minY.length - 1]!]!.y >= pt.y) {
      minY.pop();
    }
    minY.push(right);

    while (maxY.length > maxYHead && positions[maxY[maxY.length - 1]!]!.y <= pt.y) {
      maxY.pop();
    }
    maxY.push(right);

    while (
      positions[maxX[maxXHead]!]!.x - positions[minX[minXHead]!]!.x > boxSize ||
      positions[maxY[maxYHead]!]!.y - positions[minY[minYHead]!]!.y > boxSize
    ) {
      left += 1;
      if (minX[minXHead]! < left) minXHead += 1;
      if (maxX[maxXHead]! < left) maxXHead += 1;
      if (minY[minYHead]! < left) minYHead += 1;
      if (maxY[maxYHead]! < left) maxYHead += 1;
    }

    const span = right - left + 1;
    if (span > best) {
      best = span;
    }
  }

  return best;
}

/**
 * Headless deterministic round stepper mirroring the on-chain Snatchers rules
 * (`buy`, `raid`, `place`, `deposit`, `drop`, `sell_to_bank`, `move_player`, `crank_tick`).
 */
export function runHeadlessRound(options: SimRoundOptions): SimRoundSummary {
  const difficulties: readonly BotDifficulty[] = options.difficulties ?? [
    "normal",
    "normal",
    "normal",
    "normal",
    "normal",
    "normal",
  ];
  const playerCount = difficulties.length;
  const durationMs = (options.durationSec ?? ROUND_DURATION_MS / 1000) * 1000;
  const msPerSlot = ER_SLOT_TIME_MS;
  const slotsPerTick = Math.max(
    1,
    Math.round(1000 / CLIENT_SEND_RATE_HZ / msPerSlot),
  );
  const totalTicks = Math.round((durationMs / 1000) * CLIENT_SEND_RATE_HZ);
  const roundStartSlot = 100;
  const roundEndSlot = roundStartSlot + msToSlots(durationMs, msPerSlot);
  const windowSlots = getMoveWindowSlots(msPerSlot);
  const beltDirection = options.beltDirection ?? "ltr";
  const viewDelayTicks = Math.max(0, Math.floor(options.viewDelayTicks ?? 0));
  const interactRangePx = options.interactRangePx ?? DEFAULT_WORLD_INTERACT_RANGE_PX;
  const interactRangeSq = interactRangePx * interactRangePx;
  const tagRangeSq = TAG_RANGE_PX * TAG_RANGE_PX;

  const worldRng = createRng(options.seed ^ 0x9e3779b9);

  const players: SimPlayer[] = [];
  const bases: SimBase[] = [];
  const brains: BotBrain[] = [];

  for (let seat = 0; seat < playerCount; seat += 1) {
    const arenaBase = ARENA_CONTRACT.bases[seat]!;
    const spawn = { x: arenaBase.spawn.x, y: arenaBase.spawn.y };
    const difficulty = difficulties[seat]!;
    const isBot = options.isBotBySeat?.[seat] ?? true;

    players.push({
      seat,
      difficulty,
      isBot,
      position: spawn,
      cash: STARTING_CASH,
      carrying: null,
      depositCrossingCreatureId: null,
      stunnedUntilSlot: 0,
      recentMoves: [],
      anchorPos: spawn,
      ticksAtAnchor: 0,
      maxStuckTicks: 0,
      nonStunnedPositions: [],
      currentIdleStreak: 0,
      longestIdleStreakTicks: 0,
      lastRejectedActionKey: null,
      consecutiveSameRejection: 0,
      maxConsecutiveSameRejection: 0,
      buys: 0,
      places: 0,
      grabs: 0,
      deposits: 0,
      steals: 0,
      tags: 0,
      locks: 0,
      insurances: 0,
      sales: 0,
      drops: 0,
      moveRejections: 0,
      nonMoveRejections: 0,
    });

    bases.push({
      seat,
      pedestals: new Array<SimCreature | null>(PEDESTALS_PER_BASE).fill(null),
      insuredUntilSlot: new Array<number>(PEDESTALS_PER_BASE).fill(0),
      reservedPedestals: 0,
      lockUntilSlot: 0,
      lockReadySlot: 0,
    });

    const customBrain = options.customBrains?.get(seat);
    brains.push(
      customBrain ??
        createBrain({
          seat,
          difficulty,
          rng: createRng((options.seed * 1000003 + seat * 7919 + 17) >>> 0),
          guarantees: options.guaranteesBySeat?.[seat],
        }),
    );
  }

  let belt: SimBeltItem[] = [];
  let nextCreatureId = 1;
  let nextSpawnSlot = roundStartSlot;
  let nextIncomeSlot = roundStartSlot + INCOME_SETTLE_INTERVAL_SLOTS;

  let moveAttempts = 0;
  let moveRejections = 0;
  let nonMoveRejections = 0;
  const rejectionsByReason: Partial<Record<Rejection, number>> = {};
  const rejectionsByActionKind: Partial<Record<BotIntent["kind"], number>> = {};

  const restoreStolenToVictim = (carried: SimCarried): void => {
    const origBase = bases[carried.originalOwnerSeat]!;
    const fp = carried.fromPedestal;
    if (fp >= 0 && fp < origBase.pedestals.length) {
      origBase.pedestals[fp] = carried.creature;
      origBase.reservedPedestals &= ~(1 << fp);
    }
  };

  const captureSnapshot = (slot: number): WorldSnapshot => {
    const beltViews: BeltItemView[] = [];
    for (const item of belt) {
      const pos = beltItemPosition(item, slot);
      if (!pos) continue;
      beltViews.push({
        id: item.creature.id,
        position: pos,
        direction: item.direction,
        price: item.creature.price,
        rarity: item.creature.rarity,
        expiresAtSlot: item.expiresAtSlot,
        mutation: item.creature.mutation,
        incomePerSec: item.creature.incomePerSec,
        bankValue: item.creature.bankValue,
        species: item.creature.species,
      });
    }
    return {
      slot,
      players: players.map((p) => ({
        seat: p.seat,
        position: p.position,
        cash: p.cash,
        carrying: p.carrying
          ? {
              creatureId: p.carrying.creatureId,
              kind: p.carrying.kind,
              originalOwnerSeat: p.carrying.originalOwnerSeat,
              fromPedestal: p.carrying.fromPedestal,
              rarity: p.carrying.rarity,
              mutation: p.carrying.mutation,
              incomePerSec: p.carrying.incomePerSec,
              bankValue: p.carrying.bankValue,
              price: p.carrying.price,
            }
          : null,
        depositCrossingCreatureId: p.depositCrossingCreatureId,
        isBot: p.isBot,
        stunnedUntilSlot: p.stunnedUntilSlot,
        recentMoves: p.recentMoves.slice(),
      })),
      bases: bases.map((b) => ({
        seat: b.seat,
        pedestals: b.pedestals.slice(),
        lockUntilSlot: b.lockUntilSlot,
        lockReadySlot: b.lockReadySlot,
        insuredUntilSlot: b.insuredUntilSlot.slice(),
        reservedPedestals: b.reservedPedestals,
        active: true,
      })),
      belt: beltViews,
    };
  };

  const viewFromSnapshot = (snap: WorldSnapshot, seat: number): WorldView => {
    const me = snap.players[seat]!;
    const playerViews: PlayerView[] = snap.players.map((p) => ({
      seat: p.seat,
      position: p.position,
      carrying: p.carrying,
      isBot: p.isBot,
      active: true,
      stunnedUntilSlot: p.stunnedUntilSlot,
    }));
    return {
      slot: snap.slot,
      msPerSlot,
      roundStartSlot,
      roundEndSlot,
      me: {
        seat: me.seat,
        position: me.position,
        carrying: me.carrying,
        cash: me.cash,
        stunnedUntilSlot: me.stunnedUntilSlot,
        recentMoves: me.recentMoves,
        depositCrossingCreatureId: me.depositCrossingCreatureId,
      },
      players: playerViews,
      bases: snap.bases,
      belt: snap.belt,
    };
  };

  const snapshotHistory: WorldSnapshot[] = [];

  const recordRejection = (
    player: SimPlayer,
    brain: BotBrain,
    intent: BotIntent,
    reason: Rejection,
    view: WorldView,
  ): void => {
    rejectionsByReason[reason] = (rejectionsByReason[reason] ?? 0) + 1;
    rejectionsByActionKind[intent.kind] =
      (rejectionsByActionKind[intent.kind] ?? 0) + 1;
    if (intent.kind === "move") {
      moveRejections += 1;
      player.moveRejections += 1;
    } else {
      nonMoveRejections += 1;
      player.nonMoveRejections += 1;
      const key = intentActionKey(intent);
      if (player.lastRejectedActionKey === key) {
        player.consecutiveSameRejection += 1;
      } else {
        player.lastRejectedActionKey = key;
        player.consecutiveSameRejection = 1;
      }
      if (player.consecutiveSameRejection > player.maxConsecutiveSameRejection) {
        player.maxConsecutiveSameRejection = player.consecutiveSameRejection;
      }
    }
    brain.onRejected(intent, reason, view);
  };

  const seatOrder = Array.from({ length: playerCount }, (_, i) => i);

  for (let tick = 0; tick < totalTicks; tick += 1) {
    const slot = roundStartSlot + tick * slotsPerTick;

    // 1. Expire finished belt items
    if (belt.length > 0) {
      belt = belt.filter((item) => beltItemPosition(item, slot) !== null);
    }

    // 2. Spawn conveyor item on schedule
    if (slot >= nextSpawnSlot) {
      if (belt.length < CONVEYOR_MAX_VISIBLE_ITEMS) {
        const sp = pickWeighted(worldRng, SPECIES, (s) => s.spawnWeight);
        const ra = pickWeighted(worldRng, RARITIES, (r) => r.chanceBps);
        const mu = pickWeighted(worldRng, MUTATIONS, (m) => m.chanceBps);
        const speciesId = sp.id as SpeciesId;
        const rarityId = ra.id as RarityId;
        const mutationId = mu.id as MutationId;
        const creature: SimCreature = {
          id: nextCreatureId,
          species: speciesId,
          rarity: rarityId,
          mutation: mutationId,
          price: calcCreaturePrice(speciesId, rarityId),
          incomePerSec: calcCreatureIncomePerSec(speciesId, rarityId, mutationId),
          bankValue: calcCreatureBankValue(speciesId, rarityId, mutationId),
        };
        nextCreatureId += 1;
        belt.push({
          creature,
          spawnSlot: slot,
          expiresAtSlot: slot + CONVEYOR_RIDE_DURATION_SLOTS,
          direction: beltDirection,
          startOffsetPx: 0,
        });
      }
      nextSpawnSlot += CONVEYOR_SPAWN_INTERVAL_SLOTS;
    }

    // 3. Settle income every 1 s
    if (slot >= nextIncomeSlot) {
      for (let s = 0; s < playerCount; s += 1) {
        let income = 0;
        for (const c of bases[s]!.pedestals) {
          if (c !== null) {
            income += c.incomePerSec;
          }
        }
        players[s]!.cash += income;
      }
      nextIncomeSlot += INCOME_SETTLE_INTERVAL_SLOTS;
    }

    // Prune move windows at tick start and capture delayed-view snapshot if needed
    for (const p of players) {
      p.recentMoves = pruneMoveWindow(p.recentMoves, slot, windowSlots);
    }
    if (viewDelayTicks > 0) {
      snapshotHistory.push(captureSnapshot(slot));
    }

    // Shuffle seat execution order deterministically each tick
    for (let i = seatOrder.length - 1; i > 0; i -= 1) {
      const j = Math.floor(worldRng() * (i + 1));
      const tmp = seatOrder[i]!;
      seatOrder[i] = seatOrder[j]!;
      seatOrder[j] = tmp;
    }

    // 4. Execute each bot's tick
    for (const seat of seatOrder) {
      const player = players[seat]!;
      const brain = brains[seat]!;
      player.recentMoves = pruneMoveWindow(player.recentMoves, slot, windowSlots);

      const view =
        viewDelayTicks > 0
          ? viewFromSnapshot(
              snapshotHistory[Math.max(0, snapshotHistory.length - 1 - viewDelayTicks)]!,
              seat,
            )
          : viewFromSnapshot(captureSnapshot(slot), seat);

      const intent = brain.tick(view);
      const stunned = slot < player.stunnedUntilSlot;
      const ownArenaBase = ARENA_CONTRACT.bases[seat]!;
      const ownBase = bases[seat]!;

      let rejected = false;
      const reject = (reason: Rejection): void => {
        rejected = true;
        recordRejection(player, brain, intent, reason, view);
      };

      if (stunned && intent.kind !== "idle") {
        reject("Stunned");
      } else {
        switch (intent.kind) {
          case "idle":
            break;

          case "move": {
            moveAttempts += 1;
            const baseAccess: BaseAccessState[] = bases.map((b) => ({
              baseIndex: b.seat,
              active: true,
              lockUntilSlot: b.lockUntilSlot,
            }));
            const from = player.position;
            const to = intent.to;
            const res = validateMove(from, to, {
              playerBaseIndex: seat,
              carrying: player.carrying !== null,
              stunnedUntilSlot: player.stunnedUntilSlot,
              nowSlot: slot,
              bases: baseAccess,
              rateLimit: {
                nowSlot: slot,
                recentMoves: player.recentMoves,
                msPerSlot,
              },
              arena: ARENA_CONTRACT,
            });
            if (res.ok) {
              player.recentMoves = recordAcceptedMove(
                player.recentMoves,
                slot,
                from,
                to,
                windowSlots,
              );
              // Mirror move_player.rs deposit_crossing_creature_id tracking
              if (player.carrying !== null && isInsideBase(to, ownArenaBase)) {
                if (
                  !isInsideBase(from, ownArenaBase) &&
                  crossesDoorInward(from, to, ownArenaBase)
                ) {
                  player.depositCrossingCreatureId = player.carrying.creatureId;
                }
              } else {
                player.depositCrossingCreatureId = null;
              }
              player.position = to;
            } else {
              reject(res.reason);
            }
            break;
          }

          case "buy": {
            if (player.carrying !== null) {
              reject("AlreadyCarrying");
              break;
            }
            const idx = belt.findIndex((b) => b.creature.id === intent.beltItemId);
            if (idx < 0) {
              reject("EmptyBeltSlot");
              break;
            }
            const item = belt[idx]!;
            const itemPos = beltItemPosition(item, slot);
            if (!itemPos) {
              reject("EmptyBeltSlot");
              break;
            }
            if (distSq(player.position, itemPos) > interactRangeSq) {
              reject("NotInRange");
              break;
            }
            if (player.cash < item.creature.price) {
              reject("InsufficientCash");
              break;
            }
            player.cash -= item.creature.price;
            belt.splice(idx, 1);
            player.carrying = {
              creatureId: item.creature.id,
              kind: "bought",
              originalOwnerSeat: seat,
              fromPedestal: -1,
              rarity: item.creature.rarity,
              mutation: item.creature.mutation,
              incomePerSec: item.creature.incomePerSec,
              bankValue: item.creature.bankValue,
              price: item.creature.price,
              creature: item.creature,
            };
            player.depositCrossingCreatureId = null;
            player.buys += 1;
            break;
          }

          case "place": {
            if (!isInsideBase(player.position, ownArenaBase)) {
              reject("NotInRange");
              break;
            }
            const pIdx = intent.pedestalIdx;
            if (pIdx < 0 || pIdx >= PEDESTALS_PER_BASE) {
              reject("InvalidPedestal");
              break;
            }
            if (player.carrying === null) {
              reject("NotCarrying");
              break;
            }
            if (player.carrying.kind !== "bought") {
              reject("NotOwner");
              break;
            }
            if (
              ownBase.pedestals[pIdx] !== null ||
              (ownBase.reservedPedestals & (1 << pIdx)) !== 0
            ) {
              reject("NoFreePedestal");
              break;
            }
            ownBase.pedestals[pIdx] = player.carrying.creature;
            player.carrying = null;
            player.depositCrossingCreatureId = null;
            player.places += 1;
            break;
          }

          case "grab": {
            if (player.carrying !== null) {
              reject("AlreadyCarrying");
              break;
            }
            const targetSeat = intent.seat;
            const targetBase = bases[targetSeat];
            const targetArenaBase = ARENA_CONTRACT.bases[targetSeat];
            if (!targetBase || !targetArenaBase || targetSeat === seat) {
              reject("NotOwner");
              break;
            }
            const pIdx = intent.pedestalIdx;
            if (pIdx < 0 || pIdx >= PEDESTALS_PER_BASE) {
              reject("InvalidPedestal");
              break;
            }
            const pedGeo = targetArenaBase.pedestals[pIdx]!;
            if (
              !isInsideBase(player.position, targetArenaBase) ||
              distSq(player.position, pedGeo.px) > interactRangeSq
            ) {
              reject("NotInRange");
              break;
            }
            const c = targetBase.pedestals[pIdx];
            if (!c) {
              reject("EmptyPedestal");
              break;
            }
            if ((targetBase.reservedPedestals & (1 << pIdx)) !== 0) {
              reject("NoFreePedestal");
              break;
            }
            targetBase.pedestals[pIdx] = null;
            targetBase.reservedPedestals |= 1 << pIdx;
            player.carrying = {
              creatureId: c.id,
              kind: "stolen",
              originalOwnerSeat: targetSeat,
              fromPedestal: pIdx,
              rarity: c.rarity,
              mutation: c.mutation,
              incomePerSec: c.incomePerSec,
              bankValue: c.bankValue,
              price: c.price,
              creature: c,
            };
            player.depositCrossingCreatureId = null;
            player.grabs += 1;
            break;
          }

          case "deposit": {
            if (player.carrying === null) {
              reject("NotCarrying");
              break;
            }
            if (
              player.depositCrossingCreatureId !== player.carrying.creatureId ||
              !isInsideBase(player.position, ownArenaBase)
            ) {
              reject("DepositCrossingRequired");
              break;
            }
            const freeIdx = firstFreePedestal(ownBase);
            if (freeIdx === null) {
              reject("NoFreePedestal");
              break;
            }
            const carried = player.carrying;
            ownBase.pedestals[freeIdx] = carried.creature;
            player.deposits += 1;
            if (carried.kind === "stolen") {
              player.steals += 1;
              const vBase = bases[carried.originalOwnerSeat]!;
              const fp = carried.fromPedestal;
              if (fp >= 0) {
                if ((vBase.insuredUntilSlot[fp] ?? 0) > slot) {
                  players[carried.originalOwnerSeat]!.cash +=
                    (carried.creature.bankValue * INSURANCE_PAYOUT_BANK_VALUE_PCT) /
                    100;
                }
                vBase.reservedPedestals &= ~(1 << fp);
              }
            }
            player.carrying = null;
            player.depositCrossingCreatureId = null;
            break;
          }

          case "tag": {
            const carrier = players[intent.carrierSeat];
            if (!carrier || intent.carrierSeat === seat) {
              reject("NotOwner");
              break;
            }
            if (!carrier.carrying) {
              reject("NotCarrying");
              break;
            }
            if (
              carrier.carrying.kind !== "stolen" ||
              carrier.carrying.originalOwnerSeat !== seat
            ) {
              reject("NotOwner");
              break;
            }
            if (distSq(player.position, carrier.position) > tagRangeSq) {
              reject("NotInRange");
              break;
            }
            restoreStolenToVictim(carrier.carrying);
            carrier.carrying = null;
            carrier.depositCrossingCreatureId = null;
            carrier.stunnedUntilSlot = slot + TAG_STUN_DURATION_SLOTS;
            player.tags += 1;
            break;
          }

          case "drop": {
            if (player.carrying === null) {
              reject("NotCarrying");
              break;
            }
            if (isInsideAnyBase(player.position)) {
              reject("NotInRange");
              break;
            }
            const carried = player.carrying;
            if (carried.kind === "stolen") {
              restoreStolenToVictim(carried);
            } else if (belt.length < CONVEYOR_MAX_VISIBLE_ITEMS) {
              const beltGeo = ARENA_CONTRACT.belt;
              const rawOffset =
                beltDirection === "ltr"
                  ? player.position.x - beltGeo.startPx.x
                  : beltGeo.endPx.x - player.position.x;
              const clampedOffset = Math.max(
                0,
                Math.min(beltGeo.lengthPx - 1, rawOffset),
              );
              belt.push({
                creature: carried.creature,
                spawnSlot: slot,
                expiresAtSlot: slot + CONVEYOR_RIDE_DURATION_SLOTS,
                direction: beltDirection,
                startOffsetPx: clampedOffset,
              });
            }
            player.carrying = null;
            player.depositCrossingCreatureId = null;
            player.drops += 1;
            break;
          }

          case "lockDoor": {
            if (slot < ownBase.lockReadySlot) {
              reject("NotOwner");
              break;
            }
            ownBase.lockUntilSlot = slot + DOOR_LOCK_DURATION_SLOTS;
            ownBase.lockReadySlot = ownBase.lockUntilSlot + DOOR_LOCK_RECHARGE_SLOTS;
            player.locks += 1;
            break;
          }

          case "buyInsurance": {
            if (
              !isInsideBase(player.position, ownArenaBase) ||
              distSq(player.position, ownArenaBase.kiosk) > interactRangeSq
            ) {
              reject("NotInRange");
              break;
            }
            const pIdx = intent.pedestalIdx;
            if (pIdx < 0 || pIdx >= PEDESTALS_PER_BASE) {
              reject("InvalidPedestal");
              break;
            }
            if (ownBase.pedestals[pIdx] === null) {
              reject("EmptyPedestal");
              break;
            }
            if (player.cash < INSURANCE_COST) {
              reject("InsufficientCash");
              break;
            }
            player.cash -= INSURANCE_COST;
            ownBase.insuredUntilSlot[pIdx] = slot + INSURANCE_DURATION_SLOTS;
            player.insurances += 1;
            break;
          }

          case "sellToBank": {
            // Mirrors sell_to_bank.rs (OwnPedestal::validate): inside own base, no kiosk distance check
            if (!isInsideBase(player.position, ownArenaBase)) {
              reject("NotInRange");
              break;
            }
            const pIdx = intent.pedestalIdx;
            if (pIdx < 0 || pIdx >= PEDESTALS_PER_BASE) {
              reject("InvalidPedestal");
              break;
            }
            const c = ownBase.pedestals[pIdx];
            if (!c) {
              reject("EmptyPedestal");
              break;
            }
            player.cash += c.bankValue;
            ownBase.pedestals[pIdx] = null;
            ownBase.insuredUntilSlot[pIdx] = 0;
            player.sales += 1;
            break;
          }
        }
      }

      // Reset consecutive-same-rejection streak whenever a non-move action succeeds or player moves/idles
      if (!rejected && intent.kind !== "idle") {
        player.lastRejectedActionKey = null;
        player.consecutiveSameRejection = 0;
      }

      // Progress & confinement tracking
      if (!stunned) {
        player.nonStunnedPositions.push(player.position);
        if (intent.kind === "idle") {
          player.currentIdleStreak += 1;
          if (player.currentIdleStreak > player.longestIdleStreakTicks) {
            player.longestIdleStreakTicks = player.currentIdleStreak;
          }
        } else {
          player.currentIdleStreak = 0;
        }
      } else {
        player.currentIdleStreak = 0;
      }

      // Legacy stuck tracking: +/- 2 px while not stunned and not idle by choice
      if (stunned || intent.kind === "idle") {
        player.anchorPos = player.position;
        player.ticksAtAnchor = 0;
      } else if (
        Math.abs(player.position.x - player.anchorPos.x) <= 2 &&
        Math.abs(player.position.y - player.anchorPos.y) <= 2
      ) {
        player.ticksAtAnchor += 1;
        if (player.ticksAtAnchor > player.maxStuckTicks) {
          player.maxStuckTicks = player.ticksAtAnchor;
        }
      } else {
        player.anchorPos = player.position;
        player.ticksAtAnchor = 1;
      }
    }
  }

  // End of round: return any carried creatures (matching crank_tick.rs return_carries)
  for (const p of players) {
    if (!p.carrying) continue;
    if (p.carrying.kind === "stolen") {
      restoreStolenToVictim(p.carrying);
    } else {
      const ownBase = bases[p.seat]!;
      const freeIdx = firstFreePedestal(ownBase);
      if (freeIdx !== null) {
        ownBase.pedestals[freeIdx] = p.carrying.creature;
      } else {
        p.cash += p.carrying.creature.bankValue;
      }
    }
    p.carrying = null;
    p.depositCrossingCreatureId = null;
  }

  const perSeat: SeatSimMetrics[] = players.map((p) => {
    const b = bases[p.seat]!;
    let pedBv = 0;
    let pedCount = 0;
    for (const c of b.pedestals) {
      if (c !== null) {
        pedBv += c.bankValue;
        pedCount += 1;
      }
    }
    const longestConfinedTicks = computeLongestConfinedTicks(
      p.nonStunnedPositions,
      CONFINED_BOX_PX,
    );
    return {
      seat: p.seat,
      difficulty: p.difficulty,
      cash: p.cash,
      pedestalBankValue: pedBv,
      netWorth: p.cash + pedBv,
      pedestalCount: pedCount,
      buys: p.buys,
      places: p.places,
      grabs: p.grabs,
      deposits: p.deposits,
      steals: p.steals,
      tags: p.tags,
      locks: p.locks,
      insurances: p.insurances,
      sales: p.sales,
      drops: p.drops,
      maxStuckTicks: p.maxStuckTicks,
      longestConfinedTicks,
      longestIdleStreakTicks: p.longestIdleStreakTicks,
      maxConsecutiveSameRejection: p.maxConsecutiveSameRejection,
      moveRejections: p.moveRejections,
      nonMoveRejections: p.nonMoveRejections,
    };
  });

  return {
    seed: options.seed,
    ticks: totalTicks,
    buys: perSeat.reduce((s, p) => s + p.buys, 0),
    places: perSeat.reduce((s, p) => s + p.places, 0),
    grabs: perSeat.reduce((s, p) => s + p.grabs, 0),
    deposits: perSeat.reduce((s, p) => s + p.deposits, 0),
    steals: perSeat.reduce((s, p) => s + p.steals, 0),
    tags: perSeat.reduce((s, p) => s + p.tags, 0),
    locks: perSeat.reduce((s, p) => s + p.locks, 0),
    insurances: perSeat.reduce((s, p) => s + p.insurances, 0),
    sales: perSeat.reduce((s, p) => s + p.sales, 0),
    drops: perSeat.reduce((s, p) => s + p.drops, 0),
    moveAttempts,
    moveRejections,
    nonMoveRejections,
    rejectionsByReason,
    rejectionsByActionKind,
    maxStuckTicksBySeat: perSeat.map((p) => p.maxStuckTicks),
    longestConfinedTicksBySeat: perSeat.map((p) => p.longestConfinedTicks),
    longestIdleStreakTicksBySeat: perSeat.map((p) => p.longestIdleStreakTicks),
    maxConsecutiveSameRejection: Math.max(
      0,
      ...perSeat.map((p) => p.maxConsecutiveSameRejection),
    ),
    netWorthBySeat: perSeat.map((p) => p.netWorth),
    perSeat,
  };
}
