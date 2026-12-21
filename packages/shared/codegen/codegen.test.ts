import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as constants from "../src/constants.ts";
import { generateConstantsTs } from "./generate-ts.ts";
import {
  CONFIG_PATH,
  SCHEMA_PATH,
  TS_OUTPUT_PATH,
  loadConfigAndSchema,
} from "./index.ts";
import type { JsonSchema, RawGameConfig } from "./types.ts";
import { validateAgainstSchema, validateGameConfig } from "./validate.ts";

function loadFresh(): { config: RawGameConfig; schema: JsonSchema } {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as JsonSchema;
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as RawGameConfig;
  return { config, schema };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe("game-config.json schema and semantic validation", () => {
  it("passes full schema and semantic validation", () => {
    const { config, schema } = loadFresh();
    const schemaRes = validateAgainstSchema(config, schema);
    expect(schemaRes.errors).toEqual([]);
    expect(schemaRes.valid).toBe(true);

    const fullRes = validateGameConfig(config, schema);
    expect(fullRes.errors).toEqual([]);
    expect(fullRes.valid).toBe(true);
  });

  it("rejects missing required fields", () => {
    const { config, schema } = loadFresh();
    const broken = clone(config) as Partial<RawGameConfig>;
    delete broken.doorLock;

    const res = validateGameConfig(broken, schema);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('"doorLock"'))).toBe(true);
  });

  it("rejects unknown additional properties", () => {
    const { config, schema } = loadFresh();
    const broken = { ...clone(config), unknownExtraField: 123 };

    const res = validateGameConfig(broken, schema);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("unknownExtraField"))).toBe(true);
  });

  it("rejects wrong field types and out-of-range values", () => {
    const { config, schema } = loadFresh();
    const broken = clone(config);
    broken.movement.maxStepPx = 0;
    broken.session.maxPlayers = 99;
    broken.economy.cashUnit = "milli" as "whole";

    const res = validateGameConfig(broken, schema);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes("maxStepPx"))).toBe(true);
    expect(res.errors.some((e) => e.includes("maxPlayers"))).toBe(true);
    expect(res.errors.some((e) => e.includes("cashUnit"))).toBe(true);
  });

  it("rejects rarity or mutation chances that do not sum to 100%", () => {
    const { config, schema } = loadFresh();
    const brokenRarities = clone(config);
    brokenRarities.rarities[0]!.chancePct = 50;
    expect(validateGameConfig(brokenRarities, schema).valid).toBe(false);

    const brokenMutations = clone(config);
    brokenMutations.mutations[0]!.chancePct = 90;
    expect(validateGameConfig(brokenMutations, schema).valid).toBe(false);
  });

  it("rejects non-contiguous species ids and duplicate keys", () => {
    const { config, schema } = loadFresh();
    const badId = clone(config);
    badId.species[2]!.id = 99;
    expect(validateGameConfig(badId, schema).valid).toBe(false);

    const dupKey = clone(config);
    dupKey.species[1]!.key = dupKey.species[0]!.key;
    expect(validateGameConfig(dupKey, schema).valid).toBe(false);
  });

  it("rejects cross-field geometry and movement mismatches", () => {
    const { config, schema } = loadFresh();

    const badGrid = clone(config);
    badGrid.map.worldWidthPx = 1000;
    expect(validateGameConfig(badGrid, schema).valid).toBe(false);

    const badSpeed = clone(config);
    badSpeed.movement.carryingSpeedPxPerSec =
      config.movement.carryingSpeedPxPerSec + 10;
    expect(validateGameConfig(badSpeed, schema).valid).toBe(false);

    const badSendRate = clone(config);
    badSendRate.movement.clientSendIntervalMs = 200;
    expect(validateGameConfig(badSendRate, schema).valid).toBe(false);

    const badDifficulty = clone(config);
    badDifficulty.bots.defaultDifficulty = "nightmare";
    expect(validateGameConfig(badDifficulty, schema).valid).toBe(false);
  });
});

describe("TS codegen determinism and staleness", () => {
  it("matches committed packages/shared/src/constants.ts byte-for-byte", () => {
    const { config } = loadConfigAndSchema();
    const generated = generateConstantsTs(config);
    const committed = readFileSync(TS_OUTPUT_PATH, "utf8");

    expect(committed).toBe(generated);
  });

  it("is deterministic across repeated invocations", () => {
    const { config } = loadConfigAndSchema();
    const first = generateConstantsTs(config);
    const second = generateConstantsTs(config);

    expect(first).toBe(second);
  });
});

describe("generated constants match GAME_DESIGN.md tables and formulas", () => {
  it("represents every GAME_DESIGN table with exact counts and totals", () => {
    expect(constants.RARITY_COUNT).toBe(4);
    expect(
      constants.RARITIES.reduce((acc, r) => acc + r.chancePct, 0),
    ).toBe(100);
    expect(
      constants.RARITIES.reduce((acc, r) => acc + r.chanceBps, 0),
    ).toBe(10000);

    expect(constants.MUTATION_COUNT).toBe(4);
    expect(
      constants.MUTATIONS.reduce((acc, m) => acc + m.chancePct, 0),
    ).toBe(100);
    expect(
      constants.MUTATIONS.reduce((acc, m) => acc + m.chanceBps, 0),
    ).toBe(10000);

    expect(constants.SPECIES_COUNT).toBe(12);
    expect(constants.SPECIES_TOTAL_SPAWN_WEIGHT).toBe(100);
  });

  it("exposes literal GAME_DESIGN session, map, movement, conveyor, steal, lock, insurance, bot and feedback values", () => {
    const { config } = loadConfigAndSchema();
    const slotMs = config.timing.erSlotTimeMs;
    const cashScale = config.economy.cashScale;

    expect(constants.MIN_PLAYERS).toBe(config.session.minPlayers);
    expect(constants.MAX_PLAYERS).toBe(config.session.maxPlayers);
    expect(constants.ROUND_DURATION_MS).toBe(config.session.roundDurationMs);
    expect(constants.ROUND_DURATION_SLOTS).toBe(
      Math.ceil(config.session.roundDurationMs / slotMs),
    );

    expect(constants.WORLD_WIDTH_PX).toBe(config.map.worldWidthPx);
    expect(constants.WORLD_HEIGHT_PX).toBe(config.map.worldHeightPx);
    expect(constants.TILE_SIZE_PX).toBe(config.map.tileSizePx);
    expect(constants.GRID_WIDTH_TILES).toBe(config.map.gridWidthTiles);
    expect(constants.GRID_HEIGHT_TILES).toBe(config.map.gridHeightTiles);
    expect(constants.BASE_SLOT_COUNT).toBe(config.map.baseSlotCount);
    expect(constants.BASE_WIDTH_TILES).toBe(config.map.baseWidthTiles);
    expect(constants.BASE_HEIGHT_TILES).toBe(config.map.baseHeightTiles);
    expect(constants.DOOR_WIDTH_TILES).toBe(config.map.doorWidthTiles);
    expect(constants.PEDESTALS_PER_BASE).toBe(config.map.pedestalsPerBase);

    expect(constants.BASE_SPEED_PX_PER_SEC).toBe(
      config.movement.baseSpeedPxPerSec,
    );
    expect(constants.CARRYING_SPEED_PX_PER_SEC).toBe(
      config.movement.carryingSpeedPxPerSec,
    );
    expect(constants.CARRYING_SPEED_RATIO).toBe(
      config.movement.carryingSpeedRatio,
    );
    expect(constants.CLIENT_SEND_RATE_HZ).toBe(config.movement.clientSendRateHz);
    expect(constants.MAX_STEP_PX).toBe(config.movement.maxStepPx);

    expect(constants.CONVEYOR_SPAWN_INTERVAL_MS).toBe(
      config.conveyor.spawnIntervalMs,
    );
    expect(constants.CONVEYOR_SPAWN_INTERVAL_SLOTS).toBe(
      Math.ceil(config.conveyor.spawnIntervalMs / slotMs),
    );
    expect(constants.CONVEYOR_RIDE_DURATION_MS).toBe(
      config.conveyor.rideDurationMs,
    );
    expect(constants.CONVEYOR_RIDE_DURATION_SLOTS).toBe(
      Math.ceil(config.conveyor.rideDurationMs / slotMs),
    );
    expect(constants.CONVEYOR_MAX_VISIBLE_ITEMS).toBe(
      config.conveyor.maxVisibleItems,
    );

    expect(constants.STARTING_CASH).toBe(config.economy.startingCash);
    expect(constants.STARTING_CASH_MILLI).toBe(
      Math.round(config.economy.startingCash * cashScale),
    );
    expect(constants.INCOME_SETTLE_INTERVAL_MS).toBe(
      config.economy.incomeSettleIntervalMs,
    );
    expect(constants.BANK_VALUE_RATE_PCT).toBe(config.economy.bankValueRatePct);
    expect(constants.BANK_VALUE_RATE_BPS).toBe(
      Math.round(config.economy.bankValueRatePct * 100),
    );

    expect(constants.TAG_RANGE_PX).toBe(config.stealing.tagRangePx);
    expect(constants.TAG_STUN_DURATION_MS).toBe(
      config.stealing.tagStunDurationMs,
    );
    expect(constants.MAX_CARRIED_CREATURES).toBe(
      config.stealing.maxCarriedCreatures,
    );

    expect(constants.DOOR_LOCK_DURATION_MS).toBe(config.doorLock.durationMs);
    expect(constants.DOOR_LOCK_DURATION_SLOTS).toBe(
      Math.ceil(config.doorLock.durationMs / slotMs),
    );
    expect(constants.DOOR_LOCK_RECHARGE_MS).toBe(config.doorLock.rechargeMs);
    expect(constants.DOOR_LOCK_RECHARGE_SLOTS).toBe(
      Math.ceil(config.doorLock.rechargeMs / slotMs),
    );

    expect(constants.INSURANCE_COST).toBe(config.insurance.cost);
    expect(constants.INSURANCE_COST_MILLI).toBe(
      Math.round(config.insurance.cost * cashScale),
    );
    expect(constants.INSURANCE_DURATION_MS).toBe(config.insurance.durationMs);
    expect(constants.INSURANCE_DURATION_SLOTS).toBe(
      Math.ceil(config.insurance.durationMs / slotMs),
    );
    expect(constants.INSURANCE_PAYOUT_BANK_VALUE_PCT).toBe(
      config.insurance.payoutBankValuePct,
    );

    expect(constants.BOT_FILL_EMPTY_SEATS_WITHIN_MS).toBe(
      config.bots.fillEmptySeatsWithinMs,
    );
    expect(constants.BOT_FIRST_HUMAN_RAID_WITHIN_MS).toBe(
      config.bots.firstHumanRaidWithinMs,
    );
    expect(constants.BOT_DEFAULT_DIFFICULTY).toBe(config.bots.defaultDifficulty);

    expect(constants.TAG_FREEZE_FRAME_MS).toBe(
      config.feedback.tagFreezeFrameMs,
    );
    expect(constants.LOCK_COUNTDOWN_THRESHOLD_MS).toBe(
      config.feedback.lockCountdownThresholdMs,
    );
    expect(constants.INCOME_PARTICLE_INTERVAL_MS).toBe(
      config.feedback.incomeParticleIntervalMs,
    );
  });

  it("computes price, income, bank value, milli-cash, and slot conversions accurately", () => {
    const { config } = loadConfigAndSchema();
    const cashScale = config.economy.cashScale;
    const bankRatePct = config.economy.bankValueRatePct;

    // Toastrat (#1), Common, None
    const toastrat = config.species[constants.SPECIES_ID.TOASTRAT]!;
    const common = config.rarities[constants.RARITY_ID.COMMON]!;
    const noneMut = config.mutations[constants.MUTATION_ID.NONE]!;
    const expectedToastratIncomeMilli =
      Math.round(toastrat.baseIncomePerSec * cashScale) *
      common.incomeMultiplier *
      noneMut.incomeMultiplier;

    expect(
      constants.calcCreaturePrice(
        constants.SPECIES_ID.TOASTRAT,
        constants.RARITY_ID.COMMON,
      ),
    ).toBe(toastrat.basePrice * common.priceMultiplier);
    expect(
      constants.calcCreatureIncomePerSec(
        constants.SPECIES_ID.TOASTRAT,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(expectedToastratIncomeMilli / cashScale);
    expect(
      constants.calcCreatureIncomeMilliPerSec(
        constants.SPECIES_ID.TOASTRAT,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(expectedToastratIncomeMilli);

    // Mopsy (#2), Common, None -> fractional whole-cash bank value
    const mopsy = config.species[constants.SPECIES_ID.MOPSY]!;
    const expectedMopsyBankMilli = Math.round(
      (Math.round(mopsy.basePrice * cashScale) *
        common.priceMultiplier *
        noneMut.incomeMultiplier *
        bankRatePct) /
        100,
    );
    expect(
      constants.calcCreatureBankValue(
        constants.SPECIES_ID.MOPSY,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(expectedMopsyBankMilli / cashScale);
    expect(
      constants.calcCreatureBankValueMilli(
        constants.SPECIES_ID.MOPSY,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(expectedMopsyBankMilli);

    // Legendary Rainbow Quackazoid (#11):
    // price = basePrice * rarity.priceMultiplier (mutation does not raise conveyor price)
    // income = baseIncomePerSec * rarity.incomeMultiplier * mutation.incomeMultiplier
    // bank value = (bankValueRatePct / 100) * basePrice * rarity.priceMultiplier * mutation.incomeMultiplier
    const quackazoid = config.species[constants.SPECIES_ID.QUACKAZOID]!;
    const legendary = config.rarities[constants.RARITY_ID.LEGENDARY]!;
    const rainbow = config.mutations[constants.MUTATION_ID.RAINBOW]!;
    const expectedQuackIncomeMilli =
      Math.round(quackazoid.baseIncomePerSec * cashScale) *
      legendary.incomeMultiplier *
      rainbow.incomeMultiplier;
    const expectedQuackBankMilli = Math.round(
      (Math.round(quackazoid.basePrice * cashScale) *
        legendary.priceMultiplier *
        rainbow.incomeMultiplier *
        bankRatePct) /
        100,
    );

    expect(
      constants.calcCreaturePrice(
        constants.SPECIES_ID.QUACKAZOID,
        constants.RARITY_ID.LEGENDARY,
      ),
    ).toBe(quackazoid.basePrice * legendary.priceMultiplier);
    expect(
      constants.calcCreatureIncomePerSec(
        constants.SPECIES_ID.QUACKAZOID,
        constants.RARITY_ID.LEGENDARY,
        constants.MUTATION_ID.RAINBOW,
      ),
    ).toBe(expectedQuackIncomeMilli / cashScale);
    expect(
      constants.calcCreatureBankValue(
        constants.SPECIES_ID.QUACKAZOID,
        constants.RARITY_ID.LEGENDARY,
        constants.MUTATION_ID.RAINBOW,
      ),
    ).toBe(expectedQuackBankMilli / cashScale);

    // Slot conversion
    expect(constants.msToSlots(300_000, 50)).toBe(6000);
    expect(constants.msToSlots(1500, 50)).toBe(30);
    expect(constants.msToSlots(80, 50)).toBe(2);

    // Cash scale helpers
    expect(constants.toMilliCash(22.5)).toBe(22_500);
    expect(constants.fromMilliCash(22_500)).toBe(22.5);
  });
});
