import type { RawGameConfig } from "./types.ts";

function toUpperSnake(key: string): string {
  return key.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

function msToSlots(durationMs: number, slotTimeMs: number): number {
  return Math.ceil(durationMs / slotTimeMs);
}

function toMilli(wholeValue: number, cashScale: number): number {
  return Math.round(wholeValue * cashScale);
}

function toBps(pct: number): number {
  return Math.round(pct * 100);
}

function formatLiteralUnion(values: ReadonlyArray<string | number>): string {
  return values.map((v) => JSON.stringify(v)).join(" | ");
}

function renderObjectLiteral(
  entries: ReadonlyArray<readonly [string, string]>,
  indent = "  ",
): string {
  const lines = entries.map(([k, v]) => `${indent}${k}: ${v},`);
  return `{\n${lines.join("\n")}\n}`;
}

export function generateConstantsTs(config: RawGameConfig): string {
  const slotMs = config.timing.erSlotTimeMs;
  const cashScale = config.economy.cashScale;

  const rarityKeys = config.rarities.map((r) => r.key);
  const rarityIds = config.rarities.map((r) => r.id);
  const mutationKeys = config.mutations.map((m) => m.key);
  const mutationIds = config.mutations.map((m) => m.id);
  const speciesKeys = config.species.map((s) => s.key);
  const speciesIds = config.species.map((s) => s.id);
  const difficulties = config.bots.difficulties;

  const totalSpawnWeight = config.species.reduce(
    (sum, item) => sum + item.spawnWeight,
    0,
  );

  const raritiesCode = config.rarities
    .map(
      (r) =>
        `  {\n` +
        `    id: ${r.id},\n` +
        `    key: ${JSON.stringify(r.key)},\n` +
        `    name: ${JSON.stringify(r.name)},\n` +
        `    chancePct: ${r.chancePct},\n` +
        `    chanceBps: ${toBps(r.chancePct)},\n` +
        `    priceMultiplier: ${r.priceMultiplier},\n` +
        `    incomeMultiplier: ${r.incomeMultiplier},\n` +
        `    visual: ${JSON.stringify(r.visual)},\n` +
        `  },`,
    )
    .join("\n");

  const mutationsCode = config.mutations
    .map(
      (m) =>
        `  {\n` +
        `    id: ${m.id},\n` +
        `    key: ${JSON.stringify(m.key)},\n` +
        `    name: ${JSON.stringify(m.name)},\n` +
        `    chancePct: ${m.chancePct},\n` +
        `    chanceBps: ${toBps(m.chancePct)},\n` +
        `    incomeMultiplier: ${m.incomeMultiplier},\n` +
        `    visual: ${JSON.stringify(m.visual)},\n` +
        `  },`,
    )
    .join("\n");

  const speciesCode = config.species
    .map(
      (s) =>
        `  {\n` +
        `    id: ${s.id},\n` +
        `    key: ${JSON.stringify(s.key)},\n` +
        `    name: ${JSON.stringify(s.name)},\n` +
        `    basePrice: ${s.basePrice},\n` +
        `    basePriceMilli: ${toMilli(s.basePrice, cashScale)},\n` +
        `    baseIncomePerSec: ${s.baseIncomePerSec},\n` +
        `    baseIncomeMilliPerSec: ${toMilli(s.baseIncomePerSec, cashScale)},\n` +
        `    spawnWeight: ${s.spawnWeight},\n` +
        `  },`,
    )
    .join("\n");

  const rarityIdObj = renderObjectLiteral(
    config.rarities.map((r) => [toUpperSnake(r.key), String(r.id)] as const),
  );
  const mutationIdObj = renderObjectLiteral(
    config.mutations.map((m) => [toUpperSnake(m.key), String(m.id)] as const),
  );
  const speciesIdObj = renderObjectLiteral(
    config.species.map((s) => [toUpperSnake(s.key), String(s.id)] as const),
  );

  const rarityByIdObj = renderObjectLiteral(
    config.rarities.map((r, i) => [String(r.id), `RARITIES[${i}]`] as const),
  );
  const rarityByKeyObj = renderObjectLiteral(
    config.rarities.map(
      (r, i) => [JSON.stringify(r.key), `RARITIES[${i}]`] as const,
    ),
  );

  const mutationByIdObj = renderObjectLiteral(
    config.mutations.map((m, i) => [String(m.id), `MUTATIONS[${i}]`] as const),
  );
  const mutationByKeyObj = renderObjectLiteral(
    config.mutations.map(
      (m, i) => [JSON.stringify(m.key), `MUTATIONS[${i}]`] as const,
    ),
  );

  const speciesByIdObj = renderObjectLiteral(
    config.species.map((s, i) => [String(s.id), `SPECIES[${i}]`] as const),
  );
  const speciesByKeyObj = renderObjectLiteral(
    config.species.map(
      (s, i) => [JSON.stringify(s.key), `SPECIES[${i}]`] as const,
    ),
  );

  const canonicalConfig = {
    version: config.version,
    timing: config.timing,
    session: config.session,
    map: config.map,
    movement: config.movement,
    conveyor: config.conveyor,
    economy: config.economy,
    rarities: config.rarities,
    mutations: config.mutations,
    species: config.species,
    stealing: config.stealing,
    doorLock: config.doorLock,
    insurance: config.insurance,
    bots: config.bots,
    feedback: config.feedback,
  };

  return `// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
// Source: packages/shared/game-config.json
// Regenerate with: pnpm codegen

export type RarityId = ${formatLiteralUnion(rarityIds)};
export type RarityKey = ${formatLiteralUnion(rarityKeys)};

export type MutationId = ${formatLiteralUnion(mutationIds)};
export type MutationKey = ${formatLiteralUnion(mutationKeys)};

export type SpeciesId = ${formatLiteralUnion(speciesIds)};
export type SpeciesKey = ${formatLiteralUnion(speciesKeys)};

export type BotDifficulty = ${formatLiteralUnion(difficulties)};

export interface RarityDef {
  readonly id: RarityId;
  readonly key: RarityKey;
  readonly name: string;
  readonly chancePct: number;
  readonly chanceBps: number;
  readonly priceMultiplier: number;
  readonly incomeMultiplier: number;
  readonly visual: string | null;
}

export interface MutationDef {
  readonly id: MutationId;
  readonly key: MutationKey;
  readonly name: string;
  readonly chancePct: number;
  readonly chanceBps: number;
  readonly incomeMultiplier: number;
  readonly visual: string | null;
}

export interface SpeciesDef {
  readonly id: SpeciesId;
  readonly key: SpeciesKey;
  readonly name: string;
  readonly basePrice: number;
  readonly basePriceMilli: number;
  readonly baseIncomePerSec: number;
  readonly baseIncomeMilliPerSec: number;
  readonly spawnWeight: number;
}

export const CONFIG_VERSION = ${config.version} as const;

// Timing (durations in ms; slots derived using ER_SLOT_TIME_MS via Math.ceil)
export const ER_SLOT_TIME_MS = ${config.timing.erSlotTimeMs} as const;
export const CRANK_INTERVAL_MS = ${config.timing.crankIntervalMs} as const;
export const CRANK_INTERVAL_SLOTS = ${msToSlots(config.timing.crankIntervalMs, slotMs)} as const;

// Session
export const MIN_PLAYERS = ${config.session.minPlayers} as const;
export const MAX_PLAYERS = ${config.session.maxPlayers} as const;
export const ROUND_DURATION_MS = ${config.session.roundDurationMs} as const;
export const ROUND_DURATION_SLOTS = ${msToSlots(config.session.roundDurationMs, slotMs)} as const;
export const NET_WORTH_INCLUDES_CARRIED = ${config.session.netWorthIncludesCarried} as const;

// Map dimensions & base layout
export const WORLD_WIDTH_PX = ${config.map.worldWidthPx} as const;
export const WORLD_HEIGHT_PX = ${config.map.worldHeightPx} as const;
export const TILE_SIZE_PX = ${config.map.tileSizePx} as const;
export const GRID_WIDTH_TILES = ${config.map.gridWidthTiles} as const;
export const GRID_HEIGHT_TILES = ${config.map.gridHeightTiles} as const;
export const BASE_SLOT_COUNT = ${config.map.baseSlotCount} as const;
export const BASE_TOP_COUNT = ${config.map.baseTopCount} as const;
export const BASE_BOTTOM_COUNT = ${config.map.baseBottomCount} as const;
export const BASE_WIDTH_TILES = ${config.map.baseWidthTiles} as const;
export const BASE_HEIGHT_TILES = ${config.map.baseHeightTiles} as const;
export const BASE_WALL_THICKNESS_TILES = ${config.map.baseWallThicknessTiles} as const;
export const DOOR_WIDTH_TILES = ${config.map.doorWidthTiles} as const;
export const PEDESTALS_PER_BASE = ${config.map.pedestalsPerBase} as const;

// Movement
export const BASE_SPEED_PX_PER_SEC = ${config.movement.baseSpeedPxPerSec} as const;
export const CARRYING_SPEED_PX_PER_SEC = ${config.movement.carryingSpeedPxPerSec} as const;
export const CARRYING_SPEED_RATIO = ${config.movement.carryingSpeedRatio} as const;
export const CLIENT_SEND_RATE_HZ = ${config.movement.clientSendRateHz} as const;
export const CLIENT_SEND_INTERVAL_MS = ${config.movement.clientSendIntervalMs} as const;
export const MAX_STEP_PX = ${config.movement.maxStepPx} as const;

// Conveyor
export const CONVEYOR_SPAWN_INTERVAL_MS = ${config.conveyor.spawnIntervalMs} as const;
export const CONVEYOR_SPAWN_INTERVAL_SLOTS = ${msToSlots(config.conveyor.spawnIntervalMs, slotMs)} as const;
export const CONVEYOR_RIDE_DURATION_MS = ${config.conveyor.rideDurationMs} as const;
export const CONVEYOR_RIDE_DURATION_SLOTS = ${msToSlots(config.conveyor.rideDurationMs, slotMs)} as const;
export const CONVEYOR_MAX_VISIBLE_ITEMS = ${config.conveyor.maxVisibleItems} as const;

// Economy (game-config.json stores whole cash units; multiply by CASH_SCALE for onchain milli-cash)
export const CASH_UNIT = ${JSON.stringify(config.economy.cashUnit)} as const;
export const CASH_SCALE = ${config.economy.cashScale} as const;
export const STARTING_CASH = ${config.economy.startingCash} as const;
export const STARTING_CASH_MILLI = ${toMilli(config.economy.startingCash, cashScale)} as const;
export const INCOME_SETTLE_INTERVAL_MS = ${config.economy.incomeSettleIntervalMs} as const;
export const INCOME_SETTLE_INTERVAL_SLOTS = ${msToSlots(config.economy.incomeSettleIntervalMs, slotMs)} as const;
export const BANK_VALUE_RATE_PCT = ${config.economy.bankValueRatePct} as const;
export const BANK_VALUE_RATE_BPS = ${toBps(config.economy.bankValueRatePct)} as const;
export const MUTATION_AFFECTS_BUY_PRICE = ${config.economy.mutationAffectsBuyPrice} as const;
export const CARRIED_EARNS_INCOME = ${config.economy.carriedEarnsIncome} as const;

// Stealing
export const TAG_RANGE_PX = ${config.stealing.tagRangePx} as const;
export const TAG_STUN_DURATION_MS = ${config.stealing.tagStunDurationMs} as const;
export const TAG_STUN_DURATION_SLOTS = ${msToSlots(config.stealing.tagStunDurationMs, slotMs)} as const;
export const MAX_CARRIED_CREATURES = ${config.stealing.maxCarriedCreatures} as const;
export const ONLY_ORIGINAL_OWNER_CAN_TAG = ${config.stealing.onlyOriginalOwnerCanTag} as const;

// Door lock
export const DOOR_LOCK_DURATION_MS = ${config.doorLock.durationMs} as const;
export const DOOR_LOCK_DURATION_SLOTS = ${msToSlots(config.doorLock.durationMs, slotMs)} as const;
export const DOOR_LOCK_RECHARGE_MS = ${config.doorLock.rechargeMs} as const;
export const DOOR_LOCK_RECHARGE_SLOTS = ${msToSlots(config.doorLock.rechargeMs, slotMs)} as const;
export const DOOR_LOCK_EXPELS_INTRUDERS = ${config.doorLock.expelsIntruders} as const;
export const DOOR_LOCK_REMOTE_ACTIVATION = ${config.doorLock.remoteActivation} as const;

// Insurance
export const INSURANCE_COST = ${config.insurance.cost} as const;
export const INSURANCE_COST_MILLI = ${toMilli(config.insurance.cost, cashScale)} as const;
export const INSURANCE_DURATION_MS = ${config.insurance.durationMs} as const;
export const INSURANCE_DURATION_SLOTS = ${msToSlots(config.insurance.durationMs, slotMs)} as const;
export const INSURANCE_PEDESTALS_PER_PURCHASE = ${config.insurance.pedestalsPerPurchase} as const;
export const INSURANCE_PAYOUT_BANK_VALUE_PCT = ${config.insurance.payoutBankValuePct} as const;

// Bots
export const BOT_FILL_EMPTY_SEATS_WITHIN_MS = ${config.bots.fillEmptySeatsWithinMs} as const;
export const BOT_FIRST_HUMAN_RAID_WITHIN_MS = ${config.bots.firstHumanRaidWithinMs} as const;
export const BOT_DIFFICULTIES = ${JSON.stringify(config.bots.difficulties)} as const satisfies readonly BotDifficulty[];
export const BOT_DEFAULT_DIFFICULTY = ${JSON.stringify(config.bots.defaultDifficulty)} as const satisfies BotDifficulty;

// Feedback & juice
export const TAG_FREEZE_FRAME_MS = ${config.feedback.tagFreezeFrameMs} as const;
export const LOCK_COUNTDOWN_THRESHOLD_MS = ${config.feedback.lockCountdownThresholdMs} as const;
export const INCOME_PARTICLE_INTERVAL_MS = ${config.feedback.incomeParticleIntervalMs} as const;

// Rarities
export const RARITY_COUNT = ${config.rarities.length} as const;
export const RARITY_ID = ${rarityIdObj} as const;

export const RARITIES = [
${raritiesCode}
] as const satisfies readonly RarityDef[];

export const RARITY_BY_ID: Readonly<Record<RarityId, RarityDef>> = ${rarityByIdObj};

export const RARITY_BY_KEY: Readonly<Record<RarityKey, RarityDef>> = ${rarityByKeyObj};

// Mutations
export const MUTATION_COUNT = ${config.mutations.length} as const;
export const MUTATION_ID = ${mutationIdObj} as const;

export const MUTATIONS = [
${mutationsCode}
] as const satisfies readonly MutationDef[];

export const MUTATION_BY_ID: Readonly<Record<MutationId, MutationDef>> = ${mutationByIdObj};

export const MUTATION_BY_KEY: Readonly<Record<MutationKey, MutationDef>> = ${mutationByKeyObj};

// Species
export const SPECIES_COUNT = ${config.species.length} as const;
export const SPECIES_TOTAL_SPAWN_WEIGHT = ${totalSpawnWeight} as const;
export const SPECIES_ID = ${speciesIdObj} as const;

export const SPECIES = [
${speciesCode}
] as const satisfies readonly SpeciesDef[];

export const SPECIES_BY_ID: Readonly<Record<SpeciesId, SpeciesDef>> = ${speciesByIdObj};

export const SPECIES_BY_KEY: Readonly<Record<SpeciesKey, SpeciesDef>> = ${speciesByKeyObj};

// Full parsed configuration snapshot
export const GAME_CONFIG = ${JSON.stringify(canonicalConfig, null, 2)} as const;

export type GameConfig = typeof GAME_CONFIG;

// Deterministic unit conversion & economy helpers
export function msToSlots(
  durationMs: number,
  slotTimeMs: number = ER_SLOT_TIME_MS,
): number {
  return Math.ceil(durationMs / slotTimeMs);
}

export function toMilliCash(wholeCash: number): number {
  return Math.round(wholeCash * CASH_SCALE);
}

export function fromMilliCash(milliCash: number): number {
  return milliCash / CASH_SCALE;
}

export function calcCreaturePrice(
  speciesId: SpeciesId,
  rarityId: RarityId,
): number {
  return SPECIES_BY_ID[speciesId].basePrice * RARITY_BY_ID[rarityId].priceMultiplier;
}

export function calcCreaturePriceMilli(
  speciesId: SpeciesId,
  rarityId: RarityId,
): number {
  return (
    SPECIES_BY_ID[speciesId].basePriceMilli *
    RARITY_BY_ID[rarityId].priceMultiplier
  );
}

export function calcCreatureIncomeMilliPerSec(
  speciesId: SpeciesId,
  rarityId: RarityId,
  mutationId: MutationId,
): number {
  return (
    SPECIES_BY_ID[speciesId].baseIncomeMilliPerSec *
    RARITY_BY_ID[rarityId].incomeMultiplier *
    MUTATION_BY_ID[mutationId].incomeMultiplier
  );
}

export function calcCreatureIncomePerSec(
  speciesId: SpeciesId,
  rarityId: RarityId,
  mutationId: MutationId,
): number {
  return (
    calcCreatureIncomeMilliPerSec(speciesId, rarityId, mutationId) / CASH_SCALE
  );
}

export function calcCreatureBankValueMilli(
  speciesId: SpeciesId,
  rarityId: RarityId,
  mutationId: MutationId,
): number {
  return Math.round(
    (SPECIES_BY_ID[speciesId].basePriceMilli *
      RARITY_BY_ID[rarityId].priceMultiplier *
      MUTATION_BY_ID[mutationId].incomeMultiplier *
      BANK_VALUE_RATE_PCT) /
      100,
  );
}

export function calcCreatureBankValue(
  speciesId: SpeciesId,
  rarityId: RarityId,
  mutationId: MutationId,
): number {
  return calcCreatureBankValueMilli(speciesId, rarityId, mutationId) / CASH_SCALE;
}
`;
}
