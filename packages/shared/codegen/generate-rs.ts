import type { RawArenaBase, RawArenaData, RawGameConfig, RawPoint, RawRect } from "./types.ts";

const LOCAL_MS_PER_SLOT = 50;
const DEVNET_MS_PER_SLOT = 10;

function toUpperSnake(key: string): string {
  return key.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

function toMilli(wholeValue: number, cashScale: number): number {
  return Math.round(wholeValue * cashScale);
}

function toBps(pct: number): number {
  return Math.round(pct * 100);
}

function formatRustUint(value: number): string {
  const intStr = Math.round(value).toString(10);
  if (intStr.length <= 4) {
    return intStr;
  }
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, "_");
}

function formatHexByte(byte: number): string {
  return `0x${byte.toString(16).padStart(2, "0")}`;
}

function formatByteArray(bytes: readonly number[], perLine = 16): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += perLine) {
    const chunk = bytes
      .slice(i, i + perLine)
      .map(formatHexByte)
      .join(", ");
    lines.push(`    ${chunk},`);
  }
  return lines.join("\n");
}

function formatPointTile(p: RawPoint): string {
  return `PointTile { x: ${p.x}, y: ${p.y} }`;
}

function formatPointPx(p: RawPoint): string {
  return `PointPx { x: ${p.x}, y: ${p.y} }`;
}

function formatRectTile(r: RawRect): string {
  return `RectTile {\n    x: ${r.x},\n    y: ${r.y},\n    w: ${r.w},\n    h: ${r.h},\n}`;
}

function formatRectPx(r: RawRect): string {
  return `RectPx {\n    x: ${r.x},\n    y: ${r.y},\n    w: ${r.w},\n    h: ${r.h},\n}`;
}

function formatBaseDef(base: RawArenaBase): string {
  const inlineDoorTiles = `[${base.door.tiles.map(formatPointTile).join(", ")}]`;
  const doorTilesField =
    `            tiles: ${inlineDoorTiles},`.length <= 100
      ? `            tiles: ${inlineDoorTiles},`
      : `            tiles: [\n` +
        `${base.door.tiles.map((t) => `                ${formatPointTile(t)},`).join("\n")}\n` +
        `            ],`;

  const pedestals = base.pedestals
    .map(
      (ped) =>
        `            PedestalDef {\n` +
        `                index: ${ped.index},\n` +
        `                tile: ${formatPointTile(ped.tile)},\n` +
        `                px: ${formatPointPx(ped.px)},\n` +
        `            },`,
    )
    .join("\n");

  return (
    `    BaseDef {\n` +
    `        index: ${base.index},\n` +
    `        is_top: ${base.side === "top"},\n` +
    `        tile_rect: RectTile {\n` +
    `            x: ${base.tileRect.x},\n` +
    `            y: ${base.tileRect.y},\n` +
    `            w: ${base.tileRect.w},\n` +
    `            h: ${base.tileRect.h},\n` +
    `        },\n` +
    `        px_rect: RectPx {\n` +
    `            x: ${base.pxRect.x},\n` +
    `            y: ${base.pxRect.y},\n` +
    `            w: ${base.pxRect.w},\n` +
    `            h: ${base.pxRect.h},\n` +
    `        },\n` +
    `        interior_tile_rect: RectTile {\n` +
    `            x: ${base.interiorTileRect.x},\n` +
    `            y: ${base.interiorTileRect.y},\n` +
    `            w: ${base.interiorTileRect.w},\n` +
    `            h: ${base.interiorTileRect.h},\n` +
    `        },\n` +
    `        interior_px_rect: RectPx {\n` +
    `            x: ${base.interiorPxRect.x},\n` +
    `            y: ${base.interiorPxRect.y},\n` +
    `            w: ${base.interiorPxRect.w},\n` +
    `            h: ${base.interiorPxRect.h},\n` +
    `        },\n` +
    `        spawn: ${formatPointPx(base.spawn)},\n` +
    `        kiosk: ${formatPointPx(base.kiosk)},\n` +
    `        door: DoorDef {\n` +
    `            tile_rect: RectTile {\n` +
    `                x: ${base.door.tileRect.x},\n` +
    `                y: ${base.door.tileRect.y},\n` +
    `                w: ${base.door.tileRect.w},\n` +
    `                h: ${base.door.tileRect.h},\n` +
    `            },\n` +
    `            px_rect: RectPx {\n` +
    `                x: ${base.door.pxRect.x},\n` +
    `                y: ${base.door.pxRect.y},\n` +
    `                w: ${base.door.pxRect.w},\n` +
    `                h: ${base.door.pxRect.h},\n` +
    `            },\n` +
    `            line: DoorLinePx {\n` +
    `                x1: ${base.door.line.x1},\n` +
    `                y1: ${base.door.line.y1},\n` +
    `                x2: ${base.door.line.x2},\n` +
    `                y2: ${base.door.line.y2},\n` +
    `            },\n` +
    `            inward_normal_x: ${base.door.inwardNormal.x},\n` +
    `            inward_normal_y: ${base.door.inwardNormal.y},\n` +
    `${doorTilesField}\n` +
    `        },\n` +
    `        pedestals: [\n` +
    `${pedestals}\n` +
    `        ],\n` +
    `    },`
  );
}

export function generateConstantsRs(config: RawGameConfig, arena: RawArenaData): string {
  const cashScale = config.economy.cashScale;
  const totalSpawnWeight = config.species.reduce((sum, item) => sum + item.spawnWeight, 0);
  const carryingSpeedRatioBps = Math.round(config.movement.carryingSpeedRatio * 10_000);

  const rarityIdConsts = config.rarities
    .map((r) => `pub const RARITY_${toUpperSnake(r.key)}: u8 = ${r.id};`)
    .join("\n");

  const raritiesCode = config.rarities
    .map(
      (r) =>
        `    RarityDef {\n` +
        `        id: ${r.id},\n` +
        `        key: ${JSON.stringify(r.key)},\n` +
        `        chance_bps: ${formatRustUint(toBps(r.chancePct))},\n` +
        `        price_multiplier: ${formatRustUint(r.priceMultiplier)},\n` +
        `        income_multiplier: ${formatRustUint(r.incomeMultiplier)},\n` +
        `    },`,
    )
    .join("\n");

  const mutationIdConsts = config.mutations
    .map((m) => `pub const MUTATION_${toUpperSnake(m.key)}: u8 = ${m.id};`)
    .join("\n");

  const mutationsCode = config.mutations
    .map(
      (m) =>
        `    MutationDef {\n` +
        `        id: ${m.id},\n` +
        `        key: ${JSON.stringify(m.key)},\n` +
        `        chance_bps: ${formatRustUint(toBps(m.chancePct))},\n` +
        `        income_multiplier: ${formatRustUint(m.incomeMultiplier)},\n` +
        `    },`,
    )
    .join("\n");

  const speciesIdConsts = config.species
    .map((s) => `pub const SPECIES_${toUpperSnake(s.key)}: u8 = ${s.id};`)
    .join("\n");

  const speciesCode = config.species
    .map(
      (s) =>
        `    SpeciesDef {\n` +
        `        id: ${s.id},\n` +
        `        key: ${JSON.stringify(s.key)},\n` +
        `        base_price: ${formatRustUint(s.basePrice)},\n` +
        `        base_price_milli: ${formatRustUint(toMilli(s.basePrice, cashScale))},\n` +
        `        base_income_milli_per_sec: ${formatRustUint(toMilli(s.baseIncomePerSec, cashScale))},\n` +
        `        spawn_weight: ${formatRustUint(s.spawnWeight)},\n` +
        `    },`,
    )
    .join("\n");

  const basesCode = arena.bases.map(formatBaseDef).join("\n");
  const wallBitmapBytesCode = formatByteArray(arena.wallBitmap.bytes, 16);

  return `//! AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
//!
//! Sources:
//! - \`packages/shared/game-config.json\`
//! - \`packages/shared/map/arena.json\`
//!
//! Regenerate with: \`pnpm codegen\`

#![allow(dead_code)]

pub const CONFIG_VERSION: u32 = ${config.version};

// Timing (durations stored in ms; convert to ER slots at runtime via \`ms_to_slots\`)
/// Local Ephemeral Rollup slot duration in milliseconds (measured in S-SP1).
pub const LOCAL_MS_PER_SLOT: u64 = ${LOCAL_MS_PER_SLOT};
/// Devnet Ephemeral Rollup slot duration in milliseconds (measured in S-SP1).
pub const DEVNET_MS_PER_SLOT: u64 = ${DEVNET_MS_PER_SLOT};
pub const CRANK_INTERVAL_MS: u64 = ${formatRustUint(config.timing.crankIntervalMs)};

/// Converts a duration in milliseconds to ER slots using round-to-nearest.
///
/// Returns \`0\` when \`ms == 0\`, and at least \`1\` slot whenever \`ms > 0\`.
/// Panics if \`ms_per_slot == 0\`.
pub const fn ms_to_slots(ms: u64, ms_per_slot: u64) -> u64 {
    assert!(ms_per_slot > 0, "ms_per_slot must be greater than zero");
    if ms == 0 {
        return 0;
    }
    let quotient = ms / ms_per_slot;
    let remainder = ms % ms_per_slot;
    let round_up = remainder >= (ms_per_slot - ms_per_slot / 2);
    let rounded = if round_up {
        quotient.saturating_add(1)
    } else {
        quotient
    };
    if rounded == 0 {
        1
    } else {
        rounded
    }
}

// Session
pub const MIN_PLAYERS: u8 = ${config.session.minPlayers};
pub const MAX_PLAYERS: u8 = ${config.session.maxPlayers};
pub const ROUND_DURATION_MS: u64 = ${formatRustUint(config.session.roundDurationMs)};
pub const NET_WORTH_INCLUDES_CARRIED: bool = ${config.session.netWorthIncludesCarried};

// Map dimensions & base layout
pub const WORLD_WIDTH_PX: u16 = ${config.map.worldWidthPx};
pub const WORLD_HEIGHT_PX: u16 = ${config.map.worldHeightPx};
pub const TILE_SIZE_PX: u16 = ${config.map.tileSizePx};
pub const GRID_WIDTH_TILES: u16 = ${config.map.gridWidthTiles};
pub const GRID_HEIGHT_TILES: u16 = ${config.map.gridHeightTiles};
pub const BASE_SLOT_COUNT: usize = ${config.map.baseSlotCount};
pub const BASE_TOP_COUNT: usize = ${config.map.baseTopCount};
pub const BASE_BOTTOM_COUNT: usize = ${config.map.baseBottomCount};
pub const BASE_WIDTH_TILES: u16 = ${config.map.baseWidthTiles};
pub const BASE_HEIGHT_TILES: u16 = ${config.map.baseHeightTiles};
pub const BASE_WALL_THICKNESS_TILES: u16 = ${config.map.baseWallThicknessTiles};
pub const DOOR_WIDTH_TILES: usize = ${config.map.doorWidthTiles};
pub const PEDESTALS_PER_BASE: usize = ${config.map.pedestalsPerBase};

// Movement
pub const BASE_SPEED_PX_PER_SEC: u16 = ${config.movement.baseSpeedPxPerSec};
pub const CARRYING_SPEED_PX_PER_SEC: u16 = ${config.movement.carryingSpeedPxPerSec};
pub const CARRYING_SPEED_RATIO_BPS: u16 = ${formatRustUint(carryingSpeedRatioBps)};
pub const CLIENT_SEND_RATE_HZ: u16 = ${config.movement.clientSendRateHz};
pub const CLIENT_SEND_INTERVAL_MS: u64 = ${formatRustUint(config.movement.clientSendIntervalMs)};
pub const MAX_STEP_PX: u16 = ${config.movement.maxStepPx};

// Conveyor
pub const CONVEYOR_SPAWN_INTERVAL_MS: u64 = ${formatRustUint(config.conveyor.spawnIntervalMs)};
pub const CONVEYOR_RIDE_DURATION_MS: u64 = ${formatRustUint(config.conveyor.rideDurationMs)};
pub const CONVEYOR_MAX_VISIBLE_ITEMS: usize = ${config.conveyor.maxVisibleItems};

// Economy (onchain cash and income are stored in milli-cash = whole * CASH_SCALE)
pub const CASH_SCALE: u64 = ${formatRustUint(config.economy.cashScale)};
pub const STARTING_CASH: u64 = ${formatRustUint(config.economy.startingCash)};
pub const STARTING_CASH_MILLI: u64 = ${formatRustUint(toMilli(config.economy.startingCash, cashScale))};
pub const INCOME_SETTLE_INTERVAL_MS: u64 = ${formatRustUint(config.economy.incomeSettleIntervalMs)};
pub const BANK_VALUE_RATE_PCT: u16 = ${config.economy.bankValueRatePct};
pub const BANK_VALUE_RATE_BPS: u16 = ${formatRustUint(toBps(config.economy.bankValueRatePct))};
pub const MUTATION_AFFECTS_BUY_PRICE: bool = ${config.economy.mutationAffectsBuyPrice};
pub const CARRIED_EARNS_INCOME: bool = ${config.economy.carriedEarnsIncome};

// Stealing
pub const TAG_RANGE_PX: u16 = ${config.stealing.tagRangePx};
pub const TAG_STUN_DURATION_MS: u64 = ${formatRustUint(config.stealing.tagStunDurationMs)};
pub const MAX_CARRIED_CREATURES: u8 = ${config.stealing.maxCarriedCreatures};
pub const ONLY_ORIGINAL_OWNER_CAN_TAG: bool = ${config.stealing.onlyOriginalOwnerCanTag};

// Door lock
pub const DOOR_LOCK_DURATION_MS: u64 = ${formatRustUint(config.doorLock.durationMs)};
pub const DOOR_LOCK_RECHARGE_MS: u64 = ${formatRustUint(config.doorLock.rechargeMs)};
pub const DOOR_LOCK_EXPELS_INTRUDERS: bool = ${config.doorLock.expelsIntruders};
pub const DOOR_LOCK_REMOTE_ACTIVATION: bool = ${config.doorLock.remoteActivation};

// Insurance
pub const INSURANCE_COST: u64 = ${formatRustUint(config.insurance.cost)};
pub const INSURANCE_COST_MILLI: u64 = ${formatRustUint(toMilli(config.insurance.cost, cashScale))};
pub const INSURANCE_DURATION_MS: u64 = ${formatRustUint(config.insurance.durationMs)};
pub const INSURANCE_PEDESTALS_PER_PURCHASE: u8 = ${config.insurance.pedestalsPerPurchase};
pub const INSURANCE_PAYOUT_BANK_VALUE_PCT: u16 = ${config.insurance.payoutBankValuePct};
pub const INSURANCE_PAYOUT_BANK_VALUE_BPS: u16 = ${formatRustUint(toBps(config.insurance.payoutBankValuePct))};

// Rarity table
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RarityDef {
    pub id: u8,
    pub key: &'static str,
    pub chance_bps: u16,
    pub price_multiplier: u32,
    pub income_multiplier: u32,
}

pub const RARITY_COUNT: usize = ${config.rarities.length};
pub const RARITY_TOTAL_CHANCE_BPS: u16 = 10_000;
${rarityIdConsts}

pub const RARITIES: [RarityDef; RARITY_COUNT] = [
${raritiesCode}
];

// Mutation table
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MutationDef {
    pub id: u8,
    pub key: &'static str,
    pub chance_bps: u16,
    pub income_multiplier: u32,
}

pub const MUTATION_COUNT: usize = ${config.mutations.length};
pub const MUTATION_TOTAL_CHANCE_BPS: u16 = 10_000;
${mutationIdConsts}

pub const MUTATIONS: [MutationDef; MUTATION_COUNT] = [
${mutationsCode}
];

// Species table
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpeciesDef {
    pub id: u8,
    pub key: &'static str,
    pub base_price: u32,
    pub base_price_milli: u64,
    pub base_income_milli_per_sec: u32,
    pub spawn_weight: u16,
}

pub const SPECIES_COUNT: usize = ${config.species.length};
pub const SPECIES_TOTAL_SPAWN_WEIGHT: u32 = ${formatRustUint(totalSpawnWeight)};
${speciesIdConsts}

pub const SPECIES: [SpeciesDef; SPECIES_COUNT] = [
${speciesCode}
];

// Economy helpers
pub const fn calc_creature_price(species_id: u8, rarity_id: u8) -> u32 {
    SPECIES[species_id as usize].base_price * RARITIES[rarity_id as usize].price_multiplier
}

pub const fn calc_creature_price_milli(species_id: u8, rarity_id: u8) -> u64 {
    SPECIES[species_id as usize].base_price_milli
        * (RARITIES[rarity_id as usize].price_multiplier as u64)
}

pub const fn calc_creature_income_milli_per_sec(
    species_id: u8,
    rarity_id: u8,
    mutation_id: u8,
) -> u32 {
    SPECIES[species_id as usize].base_income_milli_per_sec
        * RARITIES[rarity_id as usize].income_multiplier
        * MUTATIONS[mutation_id as usize].income_multiplier
}

pub const fn calc_creature_bank_value_milli(species_id: u8, rarity_id: u8, mutation_id: u8) -> u64 {
    let scaled = SPECIES[species_id as usize].base_price_milli
        * (RARITIES[rarity_id as usize].price_multiplier as u64)
        * (MUTATIONS[mutation_id as usize].income_multiplier as u64)
        * (BANK_VALUE_RATE_BPS as u64);
    scaled / 10_000
}

// Arena geometry (from packages/shared/map/arena.json)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PointTile {
    pub x: u16,
    pub y: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PointPx {
    pub x: u16,
    pub y: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectTile {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectPx {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
}

impl RectPx {
    pub const fn contains_px(self, px: u16, py: u16) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DoorLinePx {
    pub x1: u16,
    pub y1: u16,
    pub x2: u16,
    pub y2: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DoorDef {
    pub tile_rect: RectTile,
    pub px_rect: RectPx,
    pub line: DoorLinePx,
    /// Unit inward normal X component (\`0\` for north/south doors).
    pub inward_normal_x: i8,
    /// Unit inward normal Y component (\`-1\` for top bases, \`+1\` for bottom bases).
    pub inward_normal_y: i8,
    pub tiles: [PointTile; DOOR_WIDTH_TILES],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PedestalDef {
    pub index: u8,
    pub tile: PointTile,
    pub px: PointPx,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BaseDef {
    pub index: u8,
    pub is_top: bool,
    pub tile_rect: RectTile,
    pub px_rect: RectPx,
    pub interior_tile_rect: RectTile,
    pub interior_px_rect: RectPx,
    pub spawn: PointPx,
    pub kiosk: PointPx,
    pub door: DoorDef,
    pub pedestals: [PedestalDef; PEDESTALS_PER_BASE],
}

pub const PLAZA_TILE_RECT: RectTile = ${formatRectTile(arena.plaza.tileRect)};

pub const PLAZA_PX_RECT: RectPx = ${formatRectPx(arena.plaza.pxRect)};

pub const BELT_TILE_RECT: RectTile = ${formatRectTile(arena.belt.tileRect)};

pub const BELT_PX_RECT: RectPx = ${formatRectPx(arena.belt.pxRect)};

pub const BELT_START_PX: PointPx = ${formatPointPx(arena.belt.startPx)};
pub const BELT_END_PX: PointPx = ${formatPointPx(arena.belt.endPx)};
pub const BELT_LENGTH_PX: u16 = ${arena.belt.lengthPx};

pub const BASES: [BaseDef; BASE_SLOT_COUNT] = [
${basesCode}
];

// Wall collision bitmap
/// Wall bitmap width in tiles (matches \`GRID_WIDTH_TILES\`).
pub const WALL_BITMAP_WIDTH: u16 = ${arena.widthTiles};
/// Wall bitmap height in tiles (matches \`GRID_HEIGHT_TILES\`).
pub const WALL_BITMAP_HEIGHT: u16 = ${arena.heightTiles};
/// Total tile bits in \`WALL_BITMAP\` (\`WALL_BITMAP_WIDTH * WALL_BITMAP_HEIGHT\`).
pub const WALL_BITMAP_BIT_COUNT: usize = ${arena.wallBitmap.bitCount};
/// Total bytes in \`WALL_BITMAP\` (\`ceil(WALL_BITMAP_BIT_COUNT / 8)\`).
pub const WALL_BITMAP_BYTE_COUNT: usize = ${arena.wallBitmap.byteCount};

/// Packed static wall collision bitmap from \`packages/shared/map/arena.json\`.
///
/// Encoding:
/// - Row-major tile order: \`bit_index = ty * WALL_BITMAP_WIDTH + tx\`,
///   where \`tx in 0..WALL_BITMAP_WIDTH\` (+x East) and \`ty in 0..WALL_BITMAP_HEIGHT\` (+y South).
/// - LSB-first bit order within each byte:
///   \`byte_index = bit_index >> 3\`, \`bit_offset = bit_index & 7\`.
/// - Bit value \`1\` = solid static wall, \`0\` = statically walkable.
pub const WALL_BITMAP: [u8; WALL_BITMAP_BYTE_COUNT] = [
${wallBitmapBytesCode}
];

/// Returns \`true\` if tile \`(tx, ty)\` is a solid static wall or out of arena bounds.
pub const fn is_wall_tile(tx: u16, ty: u16) -> bool {
    if tx >= WALL_BITMAP_WIDTH || ty >= WALL_BITMAP_HEIGHT {
        return true;
    }
    let idx = (ty as usize) * (WALL_BITMAP_WIDTH as usize) + (tx as usize);
    ((WALL_BITMAP[idx >> 3] >> (idx & 7)) & 1) == 1
}

/// Returns \`true\` if world pixel \`(px, py)\` lies inside a solid static wall or out of bounds.
pub const fn is_wall_px(px: u16, py: u16) -> bool {
    if px >= WORLD_WIDTH_PX || py >= WORLD_HEIGHT_PX {
        return true;
    }
    is_wall_tile(px / TILE_SIZE_PX, py / TILE_SIZE_PX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ms_to_slots_rounds_to_nearest_with_min_one() {
        assert_eq!(ms_to_slots(0, LOCAL_MS_PER_SLOT), 0);
        assert_eq!(ms_to_slots(0, DEVNET_MS_PER_SLOT), 0);

        // Positive sub-half-slot durations clamp up to 1.
        assert_eq!(ms_to_slots(1, LOCAL_MS_PER_SLOT), 1);
        assert_eq!(ms_to_slots(24, LOCAL_MS_PER_SLOT), 1);
        assert_eq!(ms_to_slots(25, LOCAL_MS_PER_SLOT), 1);

        // Half-up rounding above 1 slot.
        assert_eq!(ms_to_slots(74, LOCAL_MS_PER_SLOT), 1);
        assert_eq!(ms_to_slots(75, LOCAL_MS_PER_SLOT), 2);
        assert_eq!(ms_to_slots(80, LOCAL_MS_PER_SLOT), 2);
        assert_eq!(ms_to_slots(80, DEVNET_MS_PER_SLOT), 8);

        // Exact game durations under local (50 ms) and devnet (10 ms) ER slot times.
        assert_eq!(ms_to_slots(CRANK_INTERVAL_MS, LOCAL_MS_PER_SLOT), 20);
        assert_eq!(ms_to_slots(CRANK_INTERVAL_MS, DEVNET_MS_PER_SLOT), 100);
        assert_eq!(ms_to_slots(ROUND_DURATION_MS, LOCAL_MS_PER_SLOT), 6_000);
        assert_eq!(ms_to_slots(ROUND_DURATION_MS, DEVNET_MS_PER_SLOT), 30_000);
        assert_eq!(ms_to_slots(TAG_STUN_DURATION_MS, LOCAL_MS_PER_SLOT), 30);
        assert_eq!(ms_to_slots(TAG_STUN_DURATION_MS, DEVNET_MS_PER_SLOT), 150);

        // Odd divisors and large values do not overflow.
        assert_eq!(ms_to_slots(1, 3), 1);
        assert_eq!(ms_to_slots(4, 3), 1);
        assert_eq!(ms_to_slots(5, 3), 2);
        assert_eq!(ms_to_slots(u64::MAX, DEVNET_MS_PER_SLOT), u64::MAX / 10 + 1);
    }

    #[test]
    fn tables_match_totals_and_economy_formulas() {
        let rarity_bps: u32 = RARITIES.iter().map(|r| u32::from(r.chance_bps)).sum();
        assert_eq!(rarity_bps, u32::from(RARITY_TOTAL_CHANCE_BPS));

        let mutation_bps: u32 = MUTATIONS.iter().map(|m| u32::from(m.chance_bps)).sum();
        assert_eq!(mutation_bps, u32::from(MUTATION_TOTAL_CHANCE_BPS));

        let spawn_weight: u32 = SPECIES.iter().map(|s| u32::from(s.spawn_weight)).sum();
        assert_eq!(spawn_weight, SPECIES_TOTAL_SPAWN_WEIGHT);

        // Economy helpers follow the table values, so tuning game-config.json
        // never needs a test edit here.
        let toastrat = &SPECIES[SPECIES_TOASTRAT as usize];
        let common = &RARITIES[RARITY_COMMON as usize];
        assert_eq!(
            calc_creature_price(SPECIES_TOASTRAT, RARITY_COMMON),
            toastrat.base_price * common.price_multiplier
        );
        assert_eq!(
            toastrat.base_price_milli,
            u64::from(toastrat.base_price) * CASH_SCALE
        );
        assert_eq!(
            calc_creature_income_milli_per_sec(SPECIES_TOASTRAT, RARITY_COMMON, MUTATION_NONE),
            toastrat.base_income_milli_per_sec
                * common.income_multiplier
                * MUTATIONS[MUTATION_NONE as usize].income_multiplier
        );

        let mopsy = &SPECIES[SPECIES_MOPSY as usize];
        assert_eq!(
            calc_creature_bank_value_milli(SPECIES_MOPSY, RARITY_COMMON, MUTATION_NONE),
            mopsy.base_price_milli
                * u64::from(common.price_multiplier)
                * u64::from(BANK_VALUE_RATE_BPS)
                / 10_000
        );

        let quack = &SPECIES[SPECIES_QUACKAZOID as usize];
        let legendary = &RARITIES[RARITY_LEGENDARY as usize];
        let rainbow = &MUTATIONS[MUTATION_RAINBOW as usize];
        assert_eq!(
            calc_creature_price_milli(SPECIES_QUACKAZOID, RARITY_LEGENDARY),
            u64::from(calc_creature_price(SPECIES_QUACKAZOID, RARITY_LEGENDARY)) * CASH_SCALE
        );
        assert_eq!(
            calc_creature_income_milli_per_sec(
                SPECIES_QUACKAZOID,
                RARITY_LEGENDARY,
                MUTATION_RAINBOW
            ),
            quack.base_income_milli_per_sec
                * legendary.income_multiplier
                * rainbow.income_multiplier
        );
        assert!(
            calc_creature_bank_value_milli(SPECIES_QUACKAZOID, RARITY_LEGENDARY, MUTATION_RAINBOW)
                > calc_creature_bank_value_milli(
                    SPECIES_QUACKAZOID,
                    RARITY_LEGENDARY,
                    MUTATION_NONE
                )
        );
    }

    #[test]
    fn wall_bitmap_and_base_geometry_are_consistent() {
        // Outer perimeter and out-of-bounds are solid walls.
        assert!(is_wall_tile(0, 0));
        assert!(is_wall_tile(WALL_BITMAP_WIDTH - 1, 0));
        assert!(is_wall_tile(0, WALL_BITMAP_HEIGHT - 1));
        assert!(is_wall_tile(WALL_BITMAP_WIDTH, 0));
        assert!(is_wall_px(WORLD_WIDTH_PX, 0));
        assert!(is_wall_px(0, WORLD_HEIGHT_PX));

        // Conveyor belt endpoints are walkable.
        assert!(!is_wall_px(BELT_START_PX.x, BELT_START_PX.y));
        assert!(!is_wall_px(BELT_END_PX.x, BELT_END_PX.y));

        // All base doors, spawns, kiosks, and pedestals are walkable.
        for base in BASES {
            let interior = base.interior_px_rect;
            assert!(!is_wall_px(base.spawn.x, base.spawn.y));
            assert!(!is_wall_px(base.kiosk.x, base.kiosk.y));
            assert!(interior.contains_px(base.spawn.x, base.spawn.y));
            assert!(interior.contains_px(base.kiosk.x, base.kiosk.y));

            for dt in base.door.tiles {
                assert!(!is_wall_tile(dt.x, dt.y));
            }
            for ped in base.pedestals {
                assert!(!is_wall_tile(ped.tile.x, ped.tile.y));
                assert!(!is_wall_px(ped.px.x, ped.px.y));
                assert!(interior.contains_px(ped.px.x, ped.px.y));
            }
        }
    }
}
`;
}
