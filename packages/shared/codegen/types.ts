export interface RawRarityConfig {
  id: number;
  key: string;
  name: string;
  chancePct: number;
  priceMultiplier: number;
  incomeMultiplier: number;
  visual: string | null;
}

export interface RawMutationConfig {
  id: number;
  key: string;
  name: string;
  chancePct: number;
  incomeMultiplier: number;
  visual: string | null;
}

export interface RawSpeciesConfig {
  id: number;
  key: string;
  name: string;
  basePrice: number;
  baseIncomePerSec: number;
  spawnWeight: number;
}

export interface RawGameConfig {
  $schema?: string;
  version: number;
  timing: {
    erSlotTimeMs: number;
    crankIntervalMs: number;
  };
  session: {
    minPlayers: number;
    maxPlayers: number;
    roundDurationMs: number;
    netWorthIncludesCarried: boolean;
  };
  map: {
    worldWidthPx: number;
    worldHeightPx: number;
    tileSizePx: number;
    gridWidthTiles: number;
    gridHeightTiles: number;
    baseSlotCount: number;
    baseTopCount: number;
    baseBottomCount: number;
    baseWidthTiles: number;
    baseHeightTiles: number;
    baseWallThicknessTiles: number;
    doorWidthTiles: number;
    pedestalsPerBase: number;
  };
  movement: {
    baseSpeedPxPerSec: number;
    carryingSpeedPxPerSec: number;
    carryingSpeedRatio: number;
    clientSendRateHz: number;
    clientSendIntervalMs: number;
    maxStepPx: number;
  };
  conveyor: {
    spawnIntervalMs: number;
    rideDurationMs: number;
    maxVisibleItems: number;
  };
  economy: {
    cashUnit: "whole";
    cashScale: 1000;
    startingCash: number;
    incomeSettleIntervalMs: number;
    bankValueRatePct: number;
    mutationAffectsBuyPrice: boolean;
    carriedEarnsIncome: boolean;
  };
  rarities: RawRarityConfig[];
  mutations: RawMutationConfig[];
  species: RawSpeciesConfig[];
  stealing: {
    tagRangePx: number;
    tagStunDurationMs: number;
    maxCarriedCreatures: number;
    onlyOriginalOwnerCanTag: boolean;
  };
  doorLock: {
    durationMs: number;
    rechargeMs: number;
    expelsIntruders: boolean;
    remoteActivation: boolean;
  };
  insurance: {
    cost: number;
    durationMs: number;
    pedestalsPerPurchase: number;
    payoutBankValuePct: number;
  };
  bots: {
    fillEmptySeatsWithinMs: number;
    firstHumanRaidWithinMs: number;
    difficulties: string[];
    defaultDifficulty: string;
  };
  feedback: {
    tagFreezeFrameMs: number;
    lockCountdownThresholdMs: number;
    incomeParticleIntervalMs: number;
  };
}

export type JsonSchemaType =
  | "object"
  | "array"
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "null";

export interface JsonSchema {
  $schema?: string;
  $id?: string;
  $ref?: string;
  title?: string;
  description?: string;
  type?: JsonSchemaType | JsonSchemaType[];
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  definitions?: Record<string, JsonSchema>;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}
