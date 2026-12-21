import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as constants from "../src/constants.ts";
import { generateConstantsRs } from "./generate-rs.ts";
import { generateConstantsTs } from "./generate-ts.ts";
import {
  ARENA_PATH,
  CONFIG_PATH,
  RS_OUTPUT_PATH,
  SCHEMA_PATH,
  TS_OUTPUT_PATH,
  loadArenaAndValidate,
  loadConfigAndSchema,
  runCodegen,
} from "./index.ts";
import type { JsonSchema, RawArenaData, RawGameConfig } from "./types.ts";
import {
  validateAgainstSchema,
  validateArenaAgainstConfig,
  validateGameConfig,
} from "./validate.ts";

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
    badSpeed.movement.carryingSpeedPxPerSec = 150;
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

describe("Rust codegen determinism, validation, and staleness", () => {
  it("validates arena.json against game-config.json and rejects mismatches", () => {
    const { config } = loadConfigAndSchema();
    const arena = JSON.parse(readFileSync(ARENA_PATH, "utf8")) as RawArenaData;

    const ok = validateArenaAgainstConfig(arena, config);
    expect(ok.errors).toEqual([]);
    expect(ok.valid).toBe(true);

    const badGrid = clone(arena);
    badGrid.widthTiles = 42;
    expect(validateArenaAgainstConfig(badGrid, config).valid).toBe(false);

    const badEncoding = clone(arena);
    badEncoding.wallBitmap.encoding = "packed-msb-first";
    expect(validateArenaAgainstConfig(badEncoding, config).valid).toBe(false);

    const badByteCount = clone(arena);
    badByteCount.wallBitmap.bytes = badByteCount.wallBitmap.bytes.slice(0, 10);
    expect(validateArenaAgainstConfig(badByteCount, config).valid).toBe(false);
  });

  it("matches committed programs/snatchers/src/constants.rs byte-for-byte", () => {
    const { config } = loadConfigAndSchema();
    const arena = loadArenaAndValidate(config);
    const generated = generateConstantsRs(config, arena);
    const committed = readFileSync(RS_OUTPUT_PATH, "utf8");

    expect(committed).toBe(generated);
  });

  it("is deterministic across repeated invocations", () => {
    const { config } = loadConfigAndSchema();
    const arena = loadArenaAndValidate(config);
    const first = generateConstantsRs(config, arena);
    const second = generateConstantsRs(config, arena);

    expect(first).toBe(second);
  });

  it("emits ms-based durations, slot conversion helper, tables, bases, and packed wall bitmap", () => {
    const { config } = loadConfigAndSchema();
    const arena = loadArenaAndValidate(config);
    const rust = generateConstantsRs(config, arena);

    expect(rust).toContain("pub const LOCAL_MS_PER_SLOT: u64 = 50;");
    expect(rust).toContain("pub const DEVNET_MS_PER_SLOT: u64 = 10;");
    expect(rust).toContain("pub const fn ms_to_slots(ms: u64, ms_per_slot: u64) -> u64");
    expect(rust).toContain("pub const ROUND_DURATION_MS: u64 = 300_000;");
    expect(rust).toContain("pub const RARITIES: [RarityDef; RARITY_COUNT]");
    expect(rust).toContain("pub const MUTATIONS: [MutationDef; MUTATION_COUNT]");
    expect(rust).toContain("pub const SPECIES: [SpeciesDef; SPECIES_COUNT]");
    expect(rust).toContain("pub const BASES: [BaseDef; BASE_SLOT_COUNT]");
    expect(rust).toContain("pub const WALL_BITMAP_WIDTH: u16 = 60;");
    expect(rust).toContain("pub const WALL_BITMAP_HEIGHT: u16 = 40;");
    expect(rust).toContain("pub const WALL_BITMAP: [u8; WALL_BITMAP_BYTE_COUNT]");
    expect(rust).toContain("pub const fn is_wall_tile(tx: u16, ty: u16) -> bool");
  });

  it("passes runCodegen({ check: true }) when generated files are up to date", () => {
    const result = runCodegen({ check: true });
    expect(result.changed).toBe(false);
    expect(result.outputs.map((o) => o.outputPath)).toEqual([TS_OUTPUT_PATH, RS_OUTPUT_PATH]);
  });
});

describe("generated constants match GAME_DESIGN.md tables and formulas", () => {
  it("represents every GAME_DESIGN table with exact counts and totals", () => {
    expect(constants.RARITY_COUNT).toBe(4);
    expect(constants.RARITIES.reduce((acc, r) => acc + r.chancePct, 0)).toBe(100);
    expect(constants.RARITIES.reduce((acc, r) => acc + r.chanceBps, 0)).toBe(10000);

    expect(constants.MUTATION_COUNT).toBe(4);
    expect(constants.MUTATIONS.reduce((acc, m) => acc + m.chancePct, 0)).toBe(100);
    expect(constants.MUTATIONS.reduce((acc, m) => acc + m.chanceBps, 0)).toBe(10000);

    expect(constants.SPECIES_COUNT).toBe(12);
    expect(constants.SPECIES_TOTAL_SPAWN_WEIGHT).toBe(100);
  });

  it("exposes literal GAME_DESIGN session, map, movement, conveyor, steal, lock, insurance, bot and feedback values", () => {
    expect(constants.MIN_PLAYERS).toBe(4);
    expect(constants.MAX_PLAYERS).toBe(6);
    expect(constants.ROUND_DURATION_MS).toBe(300_000);

    expect(constants.WORLD_WIDTH_PX).toBe(1920);
    expect(constants.WORLD_HEIGHT_PX).toBe(1280);
    expect(constants.TILE_SIZE_PX).toBe(32);
    expect(constants.GRID_WIDTH_TILES).toBe(60);
    expect(constants.GRID_HEIGHT_TILES).toBe(40);
    expect(constants.BASE_SLOT_COUNT).toBe(6);
    expect(constants.BASE_WIDTH_TILES).toBe(8);
    expect(constants.BASE_HEIGHT_TILES).toBe(6);
    expect(constants.DOOR_WIDTH_TILES).toBe(2);
    expect(constants.PEDESTALS_PER_BASE).toBe(6);

    expect(constants.BASE_SPEED_PX_PER_SEC).toBe(200);
    expect(constants.CARRYING_SPEED_PX_PER_SEC).toBe(120);
    expect(constants.CLIENT_SEND_RATE_HZ).toBe(10);
    expect(constants.MAX_STEP_PX).toBe(32);

    expect(constants.CONVEYOR_SPAWN_INTERVAL_MS).toBe(4000);
    expect(constants.CONVEYOR_RIDE_DURATION_MS).toBe(12000);
    expect(constants.CONVEYOR_MAX_VISIBLE_ITEMS).toBe(3);

    expect(constants.STARTING_CASH).toBe(100);
    expect(constants.STARTING_CASH_MILLI).toBe(100_000);
    expect(constants.INCOME_SETTLE_INTERVAL_MS).toBe(1000);
    expect(constants.BANK_VALUE_RATE_PCT).toBe(50);

    expect(constants.TAG_RANGE_PX).toBe(40);
    expect(constants.TAG_STUN_DURATION_MS).toBe(1500);
    expect(constants.MAX_CARRIED_CREATURES).toBe(1);

    expect(constants.DOOR_LOCK_DURATION_MS).toBe(45_000);
    expect(constants.DOOR_LOCK_RECHARGE_MS).toBe(60_000);

    expect(constants.INSURANCE_COST).toBe(50);
    expect(constants.INSURANCE_COST_MILLI).toBe(50_000);
    expect(constants.INSURANCE_DURATION_MS).toBe(60_000);
    expect(constants.INSURANCE_PAYOUT_BANK_VALUE_PCT).toBe(100);

    expect(constants.BOT_FILL_EMPTY_SEATS_WITHIN_MS).toBe(2000);
    expect(constants.BOT_FIRST_HUMAN_RAID_WITHIN_MS).toBe(90_000);
    expect(constants.BOT_DEFAULT_DIFFICULTY).toBe("normal");

    expect(constants.TAG_FREEZE_FRAME_MS).toBe(80);
    expect(constants.LOCK_COUNTDOWN_THRESHOLD_MS).toBe(10_000);
    expect(constants.INCOME_PARTICLE_INTERVAL_MS).toBe(1000);
  });

  it("computes price, income, bank value, milli-cash, and slot conversions accurately", () => {
    // Toastrat (#1): basePrice 30, baseIncome 1.5/s
    expect(
      constants.calcCreaturePrice(constants.SPECIES_ID.TOASTRAT, constants.RARITY_ID.COMMON),
    ).toBe(30);
    expect(
      constants.calcCreatureIncomePerSec(
        constants.SPECIES_ID.TOASTRAT,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(1.5);
    expect(
      constants.calcCreatureIncomeMilliPerSec(
        constants.SPECIES_ID.TOASTRAT,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(1500);

    // Mopsy (#2): basePrice 45 -> bank value 50% = 22.5 whole cash = 22_500 milli-cash
    expect(
      constants.calcCreatureBankValue(
        constants.SPECIES_ID.MOPSY,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(22.5);
    expect(
      constants.calcCreatureBankValueMilli(
        constants.SPECIES_ID.MOPSY,
        constants.RARITY_ID.COMMON,
        constants.MUTATION_ID.NONE,
      ),
    ).toBe(22_500);

    // Legendary Rainbow Quackazoid (#11):
    // price = 600 * 25 = 15_000 (mutation does not raise conveyor price)
    // income = 28 * 25 * 10 = 7_000 /s
    // bank value = 0.5 * 600 * 25 * 10 = 75_000
    expect(
      constants.calcCreaturePrice(constants.SPECIES_ID.QUACKAZOID, constants.RARITY_ID.LEGENDARY),
    ).toBe(15_000);
    expect(
      constants.calcCreatureIncomePerSec(
        constants.SPECIES_ID.QUACKAZOID,
        constants.RARITY_ID.LEGENDARY,
        constants.MUTATION_ID.RAINBOW,
      ),
    ).toBe(7_000);
    expect(
      constants.calcCreatureBankValue(
        constants.SPECIES_ID.QUACKAZOID,
        constants.RARITY_ID.LEGENDARY,
        constants.MUTATION_ID.RAINBOW,
      ),
    ).toBe(75_000);

    // Slot conversion
    expect(constants.msToSlots(300_000, 50)).toBe(6000);
    expect(constants.msToSlots(1500, 50)).toBe(30);
    expect(constants.msToSlots(80, 50)).toBe(2);

    // Cash scale helpers
    expect(constants.toMilliCash(22.5)).toBe(22_500);
    expect(constants.fromMilliCash(22_500)).toBe(22.5);
  });
});
