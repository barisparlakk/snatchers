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
  type BaseAccessState,
  type BotDifficulty,
  type MoveWindowEntry,
  type MutationId,
  type PointPx,
  type RarityId,
  type SpeciesId,
} from "shared";
import { INTERACT_RANGE_PX, createBrain } from "./brain.js";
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

export interface SimRoundOptions {
  readonly seed: number;
  readonly difficulties?: readonly BotDifficulty[];
  readonly durationSec?: number;
  readonly guaranteesBySeat?: readonly (ScriptedGuarantees | undefined)[];
  readonly isBotBySeat?: readonly boolean[];
  readonly customBrains?: ReadonlyMap<number, BotBrain>;
  readonly beltDirection?: "ltr" | "rtl";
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
  readonly moveRejections: number;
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
  readonly rejectionsByReason: Readonly<Partial<Record<Rejection, number>>>;
  readonly maxStuckTicksBySeat: readonly number[];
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
  stunnedUntilSlot: number;
  recentMoves: MoveWindowEntry[];
  // Stuck detector state
  anchorPos: PointPx;
  ticksAtAnchor: number;
  maxStuckTicks: number;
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
}

interface SimBase {
  readonly seat: number;
  readonly pedestals: (SimCreature | null)[];
  readonly insuredUntilSlot: number[];
  lockUntilSlot: number;
  lockReadySlot: number;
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

function beltItemPosition(item: SimBeltItem, slot: number): PointPx {
  const belt = ARENA_CONTRACT.belt;
  const span = Math.max(1, item.expiresAtSlot - item.spawnSlot);
  const progress = Math.max(0, Math.min(1, (slot - item.spawnSlot) / span));
  const x =
    item.direction === "ltr"
      ? belt.startPx.x + progress * belt.lengthPx
      : belt.endPx.x - progress * belt.lengthPx;
  return { x: Math.round(x), y: belt.startPx.y };
}

function firstFreeSlot(base: SimBase): number | null {
  for (let i = 0; i < base.pedestals.length; i += 1) {
    if (base.pedestals[i] === null) {
      return i;
    }
  }
  return null;
}

function distPx(a: PointPx, b: PointPx): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Headless deterministic round stepper used in tests to exercise bot brains
 * against the shared movement validator and Snatchers game rules.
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
  const slotsPerTick = Math.max(1, Math.round(1000 / CLIENT_SEND_RATE_HZ / msPerSlot));
  const totalTicks = Math.round((durationMs / 1000) * CLIENT_SEND_RATE_HZ);
  const roundStartSlot = 100;
  const roundEndSlot = roundStartSlot + msToSlots(durationMs, msPerSlot);
  const windowSlots = getMoveWindowSlots(msPerSlot);
  const beltDirection = options.beltDirection ?? "ltr";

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
      stunnedUntilSlot: 0,
      recentMoves: [],
      anchorPos: spawn,
      ticksAtAnchor: 0,
      maxStuckTicks: 0,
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
    });

    bases.push({
      seat,
      pedestals: new Array<SimCreature | null>(PEDESTALS_PER_BASE).fill(null),
      insuredUntilSlot: new Array<number>(PEDESTALS_PER_BASE).fill(0),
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
  const rejectionsByReason: Partial<Record<Rejection, number>> = {};

  const recordRejection = (
    brain: BotBrain,
    intent: BotIntent,
    reason: Rejection,
    view: WorldView,
  ): void => {
    rejectionsByReason[reason] = (rejectionsByReason[reason] ?? 0) + 1;
    brain.onRejected(intent, reason, view);
  };

  const buildView = (seat: number, slot: number): WorldView => {
    const me = players[seat]!;
    const playerViews: PlayerView[] = players.map((p) => ({
      seat: p.seat,
      position: p.position,
      carrying: p.carrying,
      isBot: p.isBot,
      active: true,
      stunnedUntilSlot: p.stunnedUntilSlot,
    }));
    const baseViews: BaseView[] = bases.map((b) => ({
      seat: b.seat,
      pedestals: b.pedestals.slice(),
      lockUntilSlot: b.lockUntilSlot,
      lockReadySlot: b.lockReadySlot,
      insuredUntilSlot: b.insuredUntilSlot.slice(),
      active: true,
    }));
    const beltViews: BeltItemView[] = belt.map((item) => ({
      id: item.creature.id,
      position: beltItemPosition(item, slot),
      direction: item.direction,
      price: item.creature.price,
      rarity: item.creature.rarity,
      expiresAtSlot: item.expiresAtSlot,
      mutation: item.creature.mutation,
      incomePerSec: item.creature.incomePerSec,
      bankValue: item.creature.bankValue,
      species: item.creature.species,
    }));

    return {
      slot,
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
      },
      players: playerViews,
      bases: baseViews,
      belt: beltViews,
    };
  };

  const seatOrder = Array.from({ length: playerCount }, (_, i) => i);

  for (let tick = 0; tick < totalTicks; tick += 1) {
    const slot = roundStartSlot + tick * slotsPerTick;

    // 1. Expire finished belt items
    if (belt.length > 0) {
      belt = belt.filter((item) => slot < item.expiresAtSlot);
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

      const view = buildView(seat, slot);
      const intent = brain.tick(view);
      const stunned = slot < player.stunnedUntilSlot;
      const ownArenaBase = ARENA_CONTRACT.bases[seat]!;
      const ownBase = bases[seat]!;

      if (stunned && intent.kind !== "idle") {
        recordRejection(brain, intent, "Stunned", view);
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
            const res = validateMove(player.position, intent.to, {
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
                player.position,
                intent.to,
                windowSlots,
              );
              player.position = intent.to;
            } else {
              moveRejections += 1;
              player.moveRejections += 1;
              recordRejection(brain, intent, res.reason, view);
            }
            break;
          }

          case "buy": {
            if (player.carrying !== null) {
              recordRejection(brain, intent, "AlreadyCarrying", view);
              break;
            }
            const idx = belt.findIndex((b) => b.creature.id === intent.beltItemId);
            if (idx < 0) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            const item = belt[idx]!;
            const itemPos = beltItemPosition(item, slot);
            if (distPx(player.position, itemPos) > INTERACT_RANGE_PX) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            if (player.cash < item.creature.price) {
              recordRejection(brain, intent, "InsufficientCash", view);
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
            player.buys += 1;
            break;
          }

          case "place": {
            if (player.carrying === null) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            if (!isInsideBase(player.position, ownArenaBase)) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            const pIdx = intent.pedestalIdx;
            if (
              pIdx < 0 ||
              pIdx >= ownBase.pedestals.length ||
              ownBase.pedestals[pIdx] !== null
            ) {
              recordRejection(brain, intent, "NoFreePedestal", view);
              break;
            }
            const carried = player.carrying;
            ownBase.pedestals[pIdx] = carried.creature;
            if (carried.kind === "stolen") {
              player.steals += 1;
              const vBase = bases[carried.originalOwnerSeat]!;
              const fp = carried.fromPedestal;
              if (fp >= 0 && slot < (vBase.insuredUntilSlot[fp] ?? 0)) {
                players[carried.originalOwnerSeat]!.cash +=
                  (carried.creature.bankValue * INSURANCE_PAYOUT_BANK_VALUE_PCT) / 100;
                vBase.insuredUntilSlot[fp] = 0;
              }
            }
            player.carrying = null;
            player.places += 1;
            break;
          }

          case "grab": {
            if (player.carrying !== null) {
              recordRejection(brain, intent, "AlreadyCarrying", view);
              break;
            }
            const targetSeat = intent.seat;
            const targetBase = bases[targetSeat];
            const targetArenaBase = ARENA_CONTRACT.bases[targetSeat];
            if (!targetBase || !targetArenaBase || targetSeat === seat) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            if (!isInsideBase(player.position, targetArenaBase)) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            const c = targetBase.pedestals[intent.pedestalIdx];
            const pedGeo = targetArenaBase.pedestals[intent.pedestalIdx];
            if (!c || !pedGeo || distPx(player.position, pedGeo.px) > INTERACT_RANGE_PX) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            targetBase.pedestals[intent.pedestalIdx] = null;
            player.carrying = {
              creatureId: c.id,
              kind: "stolen",
              originalOwnerSeat: targetSeat,
              fromPedestal: intent.pedestalIdx,
              rarity: c.rarity,
              mutation: c.mutation,
              incomePerSec: c.incomePerSec,
              bankValue: c.bankValue,
              price: c.price,
              creature: c,
            };
            player.grabs += 1;
            break;
          }

          case "deposit": {
            if (player.carrying === null || !isInsideBase(player.position, ownArenaBase)) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            const freeIdx = firstFreeSlot(ownBase);
            if (freeIdx === null) {
              recordRejection(brain, intent, "NoFreePedestal", view);
              break;
            }
            const carried = player.carrying;
            ownBase.pedestals[freeIdx] = carried.creature;
            player.deposits += 1;
            if (carried.kind === "stolen") {
              player.steals += 1;
              const vBase = bases[carried.originalOwnerSeat]!;
              const fp = carried.fromPedestal;
              if (fp >= 0 && slot < (vBase.insuredUntilSlot[fp] ?? 0)) {
                players[carried.originalOwnerSeat]!.cash +=
                  (carried.creature.bankValue * INSURANCE_PAYOUT_BANK_VALUE_PCT) / 100;
                vBase.insuredUntilSlot[fp] = 0;
              }
            }
            player.carrying = null;
            break;
          }

          case "tag": {
            const carrier = players[intent.carrierSeat];
            if (
              !carrier ||
              !carrier.carrying ||
              carrier.carrying.kind !== "stolen" ||
              carrier.carrying.originalOwnerSeat !== seat
            ) {
              recordRejection(brain, intent, "NotOwner", view);
              break;
            }
            if (distPx(player.position, carrier.position) > TAG_RANGE_PX) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            const stolen = carrier.carrying;
            const fp = stolen.fromPedestal;
            if (fp >= 0 && ownBase.pedestals[fp] === null) {
              ownBase.pedestals[fp] = stolen.creature;
            } else {
              const alt = firstFreeSlot(ownBase);
              if (alt !== null) {
                ownBase.pedestals[alt] = stolen.creature;
              }
            }
            carrier.carrying = null;
            carrier.stunnedUntilSlot = slot + TAG_STUN_DURATION_SLOTS;
            player.tags += 1;
            break;
          }

          case "drop": {
            if (player.carrying === null) {
              break;
            }
            const carried = player.carrying;
            if (carried.kind === "stolen") {
              const origBase = bases[carried.originalOwnerSeat]!;
              const fp = carried.fromPedestal;
              if (fp >= 0 && origBase.pedestals[fp] === null) {
                origBase.pedestals[fp] = carried.creature;
              } else {
                const alt = firstFreeSlot(origBase);
                if (alt !== null) {
                  origBase.pedestals[alt] = carried.creature;
                }
              }
            } else if (belt.length < CONVEYOR_MAX_VISIBLE_ITEMS) {
              belt.push({
                creature: carried.creature,
                spawnSlot: slot,
                expiresAtSlot: slot + CONVEYOR_RIDE_DURATION_SLOTS,
                direction: beltDirection,
              });
            }
            player.carrying = null;
            player.drops += 1;
            break;
          }

          case "lockDoor": {
            if (slot < ownBase.lockReadySlot) {
              recordRejection(brain, intent, "NotOwner", view);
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
              distPx(player.position, ownArenaBase.kiosk) > INTERACT_RANGE_PX
            ) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            if (player.cash < INSURANCE_COST) {
              recordRejection(brain, intent, "InsufficientCash", view);
              break;
            }
            const pIdx = intent.pedestalIdx;
            if (
              pIdx < 0 ||
              pIdx >= ownBase.pedestals.length ||
              ownBase.pedestals[pIdx] === null
            ) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            player.cash -= INSURANCE_COST;
            ownBase.insuredUntilSlot[pIdx] = slot + INSURANCE_DURATION_SLOTS;
            player.insurances += 1;
            break;
          }

          case "sellToBank": {
            if (
              !isInsideBase(player.position, ownArenaBase) ||
              distPx(player.position, ownArenaBase.kiosk) > INTERACT_RANGE_PX
            ) {
              recordRejection(brain, intent, "NotInRange", view);
              break;
            }
            const pIdx = intent.pedestalIdx;
            const c = ownBase.pedestals[pIdx];
            if (!c) {
              recordRejection(brain, intent, "NotInRange", view);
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

      // Stuck tracking: same position +/- 2 px while not stunned and not idle by choice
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

  // End of round: return any carried creatures to their owners
  for (const p of players) {
    if (!p.carrying) continue;
    const origBase = bases[p.carrying.originalOwnerSeat]!;
    const fp = p.carrying.fromPedestal;
    if (fp >= 0 && origBase.pedestals[fp] === null) {
      origBase.pedestals[fp] = p.carrying.creature;
    } else {
      const alt = firstFreeSlot(origBase);
      if (alt !== null) {
        origBase.pedestals[alt] = p.carrying.creature;
      }
    }
    p.carrying = null;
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
      moveRejections: p.moveRejections,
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
    rejectionsByReason,
    maxStuckTicksBySeat: perSeat.map((p) => p.maxStuckTicks),
    netWorthBySeat: perSeat.map((p) => p.netWorth),
    perSeat,
  };
}
