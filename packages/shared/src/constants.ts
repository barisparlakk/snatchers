// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
// Source: packages/shared/game-config.json
// Regenerate with: pnpm codegen

export type RarityId = 0 | 1 | 2 | 3;
export type RarityKey = "common" | "rare" | "epic" | "legendary";

export type MutationId = 0 | 1 | 2 | 3;
export type MutationKey = "none" | "gold" | "diamond" | "rainbow";

export type SpeciesId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
export type SpeciesKey = "pebblehog" | "toastrat" | "mopsy" | "snorklet" | "cactopus" | "wobblin" | "couchbear" | "glimp" | "bananaut" | "frogsworth" | "sprinkle_shark" | "quackazoid";

export type BotDifficulty = "easy" | "normal" | "hard";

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

export const CONFIG_VERSION = 1 as const;

// Timing (durations in ms; slots derived using ER_SLOT_TIME_MS via Math.ceil)
export const ER_SLOT_TIME_MS = 50 as const;
export const CRANK_INTERVAL_MS = 1000 as const;
export const CRANK_INTERVAL_SLOTS = 20 as const;

// Session
export const MIN_PLAYERS = 4 as const;
export const MAX_PLAYERS = 6 as const;
export const ROUND_DURATION_MS = 300000 as const;
export const ROUND_DURATION_SLOTS = 6000 as const;
export const NET_WORTH_INCLUDES_CARRIED = true as const;

// Map dimensions & base layout
export const WORLD_WIDTH_PX = 1920 as const;
export const WORLD_HEIGHT_PX = 1280 as const;
export const TILE_SIZE_PX = 32 as const;
export const GRID_WIDTH_TILES = 60 as const;
export const GRID_HEIGHT_TILES = 40 as const;
export const BASE_SLOT_COUNT = 6 as const;
export const BASE_TOP_COUNT = 3 as const;
export const BASE_BOTTOM_COUNT = 3 as const;
export const BASE_WIDTH_TILES = 8 as const;
export const BASE_HEIGHT_TILES = 6 as const;
export const BASE_WALL_THICKNESS_TILES = 1 as const;
export const DOOR_WIDTH_TILES = 2 as const;
export const PEDESTALS_PER_BASE = 6 as const;

// Movement
export const BASE_SPEED_PX_PER_SEC = 200 as const;
export const CARRYING_SPEED_PX_PER_SEC = 150 as const;
export const CARRYING_SPEED_RATIO = 0.75 as const;
export const CLIENT_SEND_RATE_HZ = 10 as const;
export const CLIENT_SEND_INTERVAL_MS = 100 as const;
export const MAX_STEP_PX = 32 as const;

// Conveyor
export const CONVEYOR_SPAWN_INTERVAL_MS = 3000 as const;
export const CONVEYOR_SPAWN_INTERVAL_SLOTS = 60 as const;
export const CONVEYOR_RIDE_DURATION_MS = 15000 as const;
export const CONVEYOR_RIDE_DURATION_SLOTS = 300 as const;
export const CONVEYOR_MAX_VISIBLE_ITEMS = 5 as const;

// Economy (game-config.json stores whole cash units; multiply by CASH_SCALE for onchain milli-cash)
export const CASH_UNIT = "whole" as const;
export const CASH_SCALE = 1000 as const;
export const STARTING_CASH = 120 as const;
export const STARTING_CASH_MILLI = 120000 as const;
export const INCOME_SETTLE_INTERVAL_MS = 1000 as const;
export const INCOME_SETTLE_INTERVAL_SLOTS = 20 as const;
export const BANK_VALUE_RATE_PCT = 70 as const;
export const BANK_VALUE_RATE_BPS = 7000 as const;
export const MUTATION_AFFECTS_BUY_PRICE = false as const;
export const CARRIED_EARNS_INCOME = false as const;

// Stealing
export const TAG_RANGE_PX = 40 as const;
export const TAG_STUN_DURATION_MS = 1500 as const;
export const TAG_STUN_DURATION_SLOTS = 30 as const;
export const MAX_CARRIED_CREATURES = 1 as const;
export const ONLY_ORIGINAL_OWNER_CAN_TAG = true as const;

// Door lock
export const DOOR_LOCK_DURATION_MS = 30000 as const;
export const DOOR_LOCK_DURATION_SLOTS = 600 as const;
export const DOOR_LOCK_RECHARGE_MS = 70000 as const;
export const DOOR_LOCK_RECHARGE_SLOTS = 1400 as const;
export const DOOR_LOCK_EXPELS_INTRUDERS = false as const;
export const DOOR_LOCK_REMOTE_ACTIVATION = true as const;

// Insurance
export const INSURANCE_COST = 70 as const;
export const INSURANCE_COST_MILLI = 70000 as const;
export const INSURANCE_DURATION_MS = 75000 as const;
export const INSURANCE_DURATION_SLOTS = 1500 as const;
export const INSURANCE_PEDESTALS_PER_PURCHASE = 1 as const;
export const INSURANCE_PAYOUT_BANK_VALUE_PCT = 80 as const;

// Bots
export const BOT_FILL_EMPTY_SEATS_WITHIN_MS = 2000 as const;
export const BOT_FIRST_HUMAN_RAID_WITHIN_MS = 90000 as const;
export const BOT_DIFFICULTIES = ["easy","normal","hard"] as const satisfies readonly BotDifficulty[];
export const BOT_DEFAULT_DIFFICULTY = "normal" as const satisfies BotDifficulty;

// Feedback & juice
export const TAG_FREEZE_FRAME_MS = 80 as const;
export const LOCK_COUNTDOWN_THRESHOLD_MS = 10000 as const;
export const INCOME_PARTICLE_INTERVAL_MS = 1000 as const;

// Rarities
export const RARITY_COUNT = 4 as const;
export const RARITY_ID = {
  COMMON: 0,
  RARE: 1,
  EPIC: 2,
  LEGENDARY: 3,
} as const;

export const RARITIES = [
  {
    id: 0,
    key: "common",
    name: "Common",
    chancePct: 60,
    chanceBps: 6000,
    priceMultiplier: 1,
    incomeMultiplier: 1,
    visual: "plain",
  },
  {
    id: 1,
    key: "rare",
    name: "Rare",
    chancePct: 25,
    chanceBps: 2500,
    priceMultiplier: 2,
    incomeMultiplier: 2,
    visual: "blue glow",
  },
  {
    id: 2,
    key: "epic",
    name: "Epic",
    chancePct: 12,
    chanceBps: 1200,
    priceMultiplier: 4,
    incomeMultiplier: 4,
    visual: "purple glow + particles",
  },
  {
    id: 3,
    key: "legendary",
    name: "Legendary",
    chancePct: 3,
    chanceBps: 300,
    priceMultiplier: 8,
    incomeMultiplier: 7,
    visual: "gold beam, screen-wide announcement",
  },
] as const satisfies readonly RarityDef[];

export const RARITY_BY_ID: Readonly<Record<RarityId, RarityDef>> = {
  0: RARITIES[0],
  1: RARITIES[1],
  2: RARITIES[2],
  3: RARITIES[3],
};

export const RARITY_BY_KEY: Readonly<Record<RarityKey, RarityDef>> = {
  "common": RARITIES[0],
  "rare": RARITIES[1],
  "epic": RARITIES[2],
  "legendary": RARITIES[3],
};

// Mutations
export const MUTATION_COUNT = 4 as const;
export const MUTATION_ID = {
  NONE: 0,
  GOLD: 1,
  DIAMOND: 2,
  RAINBOW: 3,
} as const;

export const MUTATIONS = [
  {
    id: 0,
    key: "none",
    name: "None",
    chancePct: 85,
    chanceBps: 8500,
    incomeMultiplier: 1,
    visual: null,
  },
  {
    id: 1,
    key: "gold",
    name: "Gold",
    chancePct: 10,
    chanceBps: 1000,
    incomeMultiplier: 2,
    visual: "gold tint",
  },
  {
    id: 2,
    key: "diamond",
    name: "Diamond",
    chancePct: 4,
    chanceBps: 400,
    incomeMultiplier: 3,
    visual: "crystalline shader",
  },
  {
    id: 3,
    key: "rainbow",
    name: "Rainbow",
    chancePct: 1,
    chanceBps: 100,
    incomeMultiplier: 5,
    visual: "hue-cycling shader",
  },
] as const satisfies readonly MutationDef[];

export const MUTATION_BY_ID: Readonly<Record<MutationId, MutationDef>> = {
  0: MUTATIONS[0],
  1: MUTATIONS[1],
  2: MUTATIONS[2],
  3: MUTATIONS[3],
};

export const MUTATION_BY_KEY: Readonly<Record<MutationKey, MutationDef>> = {
  "none": MUTATIONS[0],
  "gold": MUTATIONS[1],
  "diamond": MUTATIONS[2],
  "rainbow": MUTATIONS[3],
};

// Species
export const SPECIES_COUNT = 12 as const;
export const SPECIES_TOTAL_SPAWN_WEIGHT = 100 as const;
export const SPECIES_ID = {
  PEBBLEHOG: 0,
  TOASTRAT: 1,
  MOPSY: 2,
  SNORKLET: 3,
  CACTOPUS: 4,
  WOBBLIN: 5,
  COUCHBEAR: 6,
  GLIMP: 7,
  BANANAUT: 8,
  FROGSWORTH: 9,
  SPRINKLE_SHARK: 10,
  QUACKAZOID: 11,
} as const;

export const SPECIES = [
  {
    id: 0,
    key: "pebblehog",
    name: "Pebblehog",
    basePrice: 20,
    basePriceMilli: 20000,
    baseIncomePerSec: 0.6,
    baseIncomeMilliPerSec: 600,
    spawnWeight: 18,
  },
  {
    id: 1,
    key: "toastrat",
    name: "Toastrat",
    basePrice: 30,
    basePriceMilli: 30000,
    baseIncomePerSec: 0.9,
    baseIncomeMilliPerSec: 900,
    spawnWeight: 16,
  },
  {
    id: 2,
    key: "mopsy",
    name: "Mopsy",
    basePrice: 45,
    basePriceMilli: 45000,
    baseIncomePerSec: 1.2,
    baseIncomeMilliPerSec: 1200,
    spawnWeight: 14,
  },
  {
    id: 3,
    key: "snorklet",
    name: "Snorklet",
    basePrice: 60,
    basePriceMilli: 60000,
    baseIncomePerSec: 1.8,
    baseIncomeMilliPerSec: 1800,
    spawnWeight: 12,
  },
  {
    id: 4,
    key: "cactopus",
    name: "Cactopus",
    basePrice: 80,
    basePriceMilli: 80000,
    baseIncomePerSec: 2.4,
    baseIncomeMilliPerSec: 2400,
    spawnWeight: 10,
  },
  {
    id: 5,
    key: "wobblin",
    name: "Wobblin",
    basePrice: 110,
    basePriceMilli: 110000,
    baseIncomePerSec: 3,
    baseIncomeMilliPerSec: 3000,
    spawnWeight: 8,
  },
  {
    id: 6,
    key: "couchbear",
    name: "Couchbear",
    basePrice: 150,
    basePriceMilli: 150000,
    baseIncomePerSec: 4.2,
    baseIncomeMilliPerSec: 4200,
    spawnWeight: 7,
  },
  {
    id: 7,
    key: "glimp",
    name: "Glimp",
    basePrice: 200,
    basePriceMilli: 200000,
    baseIncomePerSec: 5.4,
    baseIncomeMilliPerSec: 5400,
    spawnWeight: 5,
  },
  {
    id: 8,
    key: "bananaut",
    name: "Bananaut",
    basePrice: 260,
    basePriceMilli: 260000,
    baseIncomePerSec: 7.2,
    baseIncomeMilliPerSec: 7200,
    spawnWeight: 4,
  },
  {
    id: 9,
    key: "frogsworth",
    name: "Frogsworth",
    basePrice: 340,
    basePriceMilli: 340000,
    baseIncomePerSec: 9,
    baseIncomeMilliPerSec: 9000,
    spawnWeight: 3,
  },
  {
    id: 10,
    key: "sprinkle_shark",
    name: "Sprinkle Shark",
    basePrice: 450,
    basePriceMilli: 450000,
    baseIncomePerSec: 12,
    baseIncomeMilliPerSec: 12000,
    spawnWeight: 2,
  },
  {
    id: 11,
    key: "quackazoid",
    name: "Quackazoid",
    basePrice: 600,
    basePriceMilli: 600000,
    baseIncomePerSec: 16.8,
    baseIncomeMilliPerSec: 16800,
    spawnWeight: 1,
  },
] as const satisfies readonly SpeciesDef[];

export const SPECIES_BY_ID: Readonly<Record<SpeciesId, SpeciesDef>> = {
  0: SPECIES[0],
  1: SPECIES[1],
  2: SPECIES[2],
  3: SPECIES[3],
  4: SPECIES[4],
  5: SPECIES[5],
  6: SPECIES[6],
  7: SPECIES[7],
  8: SPECIES[8],
  9: SPECIES[9],
  10: SPECIES[10],
  11: SPECIES[11],
};

export const SPECIES_BY_KEY: Readonly<Record<SpeciesKey, SpeciesDef>> = {
  "pebblehog": SPECIES[0],
  "toastrat": SPECIES[1],
  "mopsy": SPECIES[2],
  "snorklet": SPECIES[3],
  "cactopus": SPECIES[4],
  "wobblin": SPECIES[5],
  "couchbear": SPECIES[6],
  "glimp": SPECIES[7],
  "bananaut": SPECIES[8],
  "frogsworth": SPECIES[9],
  "sprinkle_shark": SPECIES[10],
  "quackazoid": SPECIES[11],
};

// Full parsed configuration snapshot
export const GAME_CONFIG = {
  "version": 1,
  "timing": {
    "erSlotTimeMs": 50,
    "crankIntervalMs": 1000
  },
  "session": {
    "minPlayers": 4,
    "maxPlayers": 6,
    "roundDurationMs": 300000,
    "netWorthIncludesCarried": true
  },
  "map": {
    "worldWidthPx": 1920,
    "worldHeightPx": 1280,
    "tileSizePx": 32,
    "gridWidthTiles": 60,
    "gridHeightTiles": 40,
    "baseSlotCount": 6,
    "baseTopCount": 3,
    "baseBottomCount": 3,
    "baseWidthTiles": 8,
    "baseHeightTiles": 6,
    "baseWallThicknessTiles": 1,
    "doorWidthTiles": 2,
    "pedestalsPerBase": 6
  },
  "movement": {
    "baseSpeedPxPerSec": 200,
    "carryingSpeedPxPerSec": 150,
    "carryingSpeedRatio": 0.75,
    "clientSendRateHz": 10,
    "clientSendIntervalMs": 100,
    "maxStepPx": 32
  },
  "conveyor": {
    "spawnIntervalMs": 3000,
    "rideDurationMs": 15000,
    "maxVisibleItems": 5
  },
  "economy": {
    "cashUnit": "whole",
    "cashScale": 1000,
    "startingCash": 120,
    "incomeSettleIntervalMs": 1000,
    "bankValueRatePct": 70,
    "mutationAffectsBuyPrice": false,
    "carriedEarnsIncome": false
  },
  "rarities": [
    {
      "id": 0,
      "key": "common",
      "name": "Common",
      "chancePct": 60,
      "priceMultiplier": 1,
      "incomeMultiplier": 1,
      "visual": "plain"
    },
    {
      "id": 1,
      "key": "rare",
      "name": "Rare",
      "chancePct": 25,
      "priceMultiplier": 2,
      "incomeMultiplier": 2,
      "visual": "blue glow"
    },
    {
      "id": 2,
      "key": "epic",
      "name": "Epic",
      "chancePct": 12,
      "priceMultiplier": 4,
      "incomeMultiplier": 4,
      "visual": "purple glow + particles"
    },
    {
      "id": 3,
      "key": "legendary",
      "name": "Legendary",
      "chancePct": 3,
      "priceMultiplier": 8,
      "incomeMultiplier": 7,
      "visual": "gold beam, screen-wide announcement"
    }
  ],
  "mutations": [
    {
      "id": 0,
      "key": "none",
      "name": "None",
      "chancePct": 85,
      "incomeMultiplier": 1,
      "visual": null
    },
    {
      "id": 1,
      "key": "gold",
      "name": "Gold",
      "chancePct": 10,
      "incomeMultiplier": 2,
      "visual": "gold tint"
    },
    {
      "id": 2,
      "key": "diamond",
      "name": "Diamond",
      "chancePct": 4,
      "incomeMultiplier": 3,
      "visual": "crystalline shader"
    },
    {
      "id": 3,
      "key": "rainbow",
      "name": "Rainbow",
      "chancePct": 1,
      "incomeMultiplier": 5,
      "visual": "hue-cycling shader"
    }
  ],
  "species": [
    {
      "id": 0,
      "key": "pebblehog",
      "name": "Pebblehog",
      "basePrice": 20,
      "baseIncomePerSec": 0.6,
      "spawnWeight": 18
    },
    {
      "id": 1,
      "key": "toastrat",
      "name": "Toastrat",
      "basePrice": 30,
      "baseIncomePerSec": 0.9,
      "spawnWeight": 16
    },
    {
      "id": 2,
      "key": "mopsy",
      "name": "Mopsy",
      "basePrice": 45,
      "baseIncomePerSec": 1.2,
      "spawnWeight": 14
    },
    {
      "id": 3,
      "key": "snorklet",
      "name": "Snorklet",
      "basePrice": 60,
      "baseIncomePerSec": 1.8,
      "spawnWeight": 12
    },
    {
      "id": 4,
      "key": "cactopus",
      "name": "Cactopus",
      "basePrice": 80,
      "baseIncomePerSec": 2.4,
      "spawnWeight": 10
    },
    {
      "id": 5,
      "key": "wobblin",
      "name": "Wobblin",
      "basePrice": 110,
      "baseIncomePerSec": 3,
      "spawnWeight": 8
    },
    {
      "id": 6,
      "key": "couchbear",
      "name": "Couchbear",
      "basePrice": 150,
      "baseIncomePerSec": 4.2,
      "spawnWeight": 7
    },
    {
      "id": 7,
      "key": "glimp",
      "name": "Glimp",
      "basePrice": 200,
      "baseIncomePerSec": 5.4,
      "spawnWeight": 5
    },
    {
      "id": 8,
      "key": "bananaut",
      "name": "Bananaut",
      "basePrice": 260,
      "baseIncomePerSec": 7.2,
      "spawnWeight": 4
    },
    {
      "id": 9,
      "key": "frogsworth",
      "name": "Frogsworth",
      "basePrice": 340,
      "baseIncomePerSec": 9,
      "spawnWeight": 3
    },
    {
      "id": 10,
      "key": "sprinkle_shark",
      "name": "Sprinkle Shark",
      "basePrice": 450,
      "baseIncomePerSec": 12,
      "spawnWeight": 2
    },
    {
      "id": 11,
      "key": "quackazoid",
      "name": "Quackazoid",
      "basePrice": 600,
      "baseIncomePerSec": 16.8,
      "spawnWeight": 1
    }
  ],
  "stealing": {
    "tagRangePx": 40,
    "tagStunDurationMs": 1500,
    "maxCarriedCreatures": 1,
    "onlyOriginalOwnerCanTag": true
  },
  "doorLock": {
    "durationMs": 30000,
    "rechargeMs": 70000,
    "expelsIntruders": false,
    "remoteActivation": true
  },
  "insurance": {
    "cost": 70,
    "durationMs": 75000,
    "pedestalsPerPurchase": 1,
    "payoutBankValuePct": 80
  },
  "bots": {
    "fillEmptySeatsWithinMs": 2000,
    "firstHumanRaidWithinMs": 90000,
    "difficulties": [
      "easy",
      "normal",
      "hard"
    ],
    "defaultDifficulty": "normal"
  },
  "feedback": {
    "tagFreezeFrameMs": 80,
    "lockCountdownThresholdMs": 10000,
    "incomeParticleIntervalMs": 1000
  }
} as const;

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
