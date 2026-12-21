//! AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
//!
//! Sources:
//! - `packages/shared/game-config.json`
//! - `packages/shared/map/arena.json`
//!
//! Regenerate with: `pnpm codegen`

#![allow(dead_code)]

pub const CONFIG_VERSION: u32 = 1;

// Timing (durations stored in ms; convert to ER slots at runtime via `ms_to_slots`)
/// Local Ephemeral Rollup slot duration in milliseconds (measured in S-SP1).
pub const LOCAL_MS_PER_SLOT: u64 = 50;
/// Devnet Ephemeral Rollup slot duration in milliseconds (measured in S-SP1).
pub const DEVNET_MS_PER_SLOT: u64 = 10;
pub const CRANK_INTERVAL_MS: u64 = 1000;

/// Converts a duration in milliseconds to ER slots using round-to-nearest.
///
/// Returns `0` when `ms == 0`, and at least `1` slot whenever `ms > 0`.
/// Panics if `ms_per_slot == 0`.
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
pub const MIN_PLAYERS: u8 = 4;
pub const MAX_PLAYERS: u8 = 6;
pub const ROUND_DURATION_MS: u64 = 300_000;
pub const NET_WORTH_INCLUDES_CARRIED: bool = true;

// Map dimensions & base layout
pub const WORLD_WIDTH_PX: u16 = 1920;
pub const WORLD_HEIGHT_PX: u16 = 1280;
pub const TILE_SIZE_PX: u16 = 32;
pub const GRID_WIDTH_TILES: u16 = 60;
pub const GRID_HEIGHT_TILES: u16 = 40;
pub const BASE_SLOT_COUNT: usize = 6;
pub const BASE_TOP_COUNT: usize = 3;
pub const BASE_BOTTOM_COUNT: usize = 3;
pub const BASE_WIDTH_TILES: u16 = 8;
pub const BASE_HEIGHT_TILES: u16 = 6;
pub const BASE_WALL_THICKNESS_TILES: u16 = 1;
pub const DOOR_WIDTH_TILES: usize = 2;
pub const PEDESTALS_PER_BASE: usize = 6;

// Movement
pub const BASE_SPEED_PX_PER_SEC: u16 = 200;
pub const CARRYING_SPEED_PX_PER_SEC: u16 = 150;
pub const CARRYING_SPEED_RATIO_BPS: u16 = 7500;
pub const CLIENT_SEND_RATE_HZ: u16 = 10;
pub const CLIENT_SEND_INTERVAL_MS: u64 = 100;
pub const MAX_STEP_PX: u16 = 32;

// Conveyor
pub const CONVEYOR_SPAWN_INTERVAL_MS: u64 = 3000;
pub const CONVEYOR_RIDE_DURATION_MS: u64 = 15_000;
pub const CONVEYOR_MAX_VISIBLE_ITEMS: usize = 5;

// Economy (onchain cash and income are stored in milli-cash = whole * CASH_SCALE)
pub const CASH_SCALE: u64 = 1000;
pub const STARTING_CASH: u64 = 120;
pub const STARTING_CASH_MILLI: u64 = 120_000;
pub const INCOME_SETTLE_INTERVAL_MS: u64 = 1000;
pub const BANK_VALUE_RATE_PCT: u16 = 70;
pub const BANK_VALUE_RATE_BPS: u16 = 7000;
pub const MUTATION_AFFECTS_BUY_PRICE: bool = false;
pub const CARRIED_EARNS_INCOME: bool = false;

// Stealing
pub const TAG_RANGE_PX: u16 = 40;
pub const TAG_STUN_DURATION_MS: u64 = 1500;
pub const MAX_CARRIED_CREATURES: u8 = 1;
pub const ONLY_ORIGINAL_OWNER_CAN_TAG: bool = true;

// Door lock
pub const DOOR_LOCK_DURATION_MS: u64 = 30_000;
pub const DOOR_LOCK_RECHARGE_MS: u64 = 70_000;
pub const DOOR_LOCK_EXPELS_INTRUDERS: bool = false;
pub const DOOR_LOCK_REMOTE_ACTIVATION: bool = true;

// Insurance
pub const INSURANCE_COST: u64 = 70;
pub const INSURANCE_COST_MILLI: u64 = 70_000;
pub const INSURANCE_DURATION_MS: u64 = 75_000;
pub const INSURANCE_PEDESTALS_PER_PURCHASE: u8 = 1;
pub const INSURANCE_PAYOUT_BANK_VALUE_PCT: u16 = 80;
pub const INSURANCE_PAYOUT_BANK_VALUE_BPS: u16 = 8000;

// Rarity table
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RarityDef {
    pub id: u8,
    pub key: &'static str,
    pub chance_bps: u16,
    pub price_multiplier: u32,
    pub income_multiplier: u32,
}

pub const RARITY_COUNT: usize = 4;
pub const RARITY_TOTAL_CHANCE_BPS: u16 = 10_000;
pub const RARITY_COMMON: u8 = 0;
pub const RARITY_RARE: u8 = 1;
pub const RARITY_EPIC: u8 = 2;
pub const RARITY_LEGENDARY: u8 = 3;

pub const RARITIES: [RarityDef; RARITY_COUNT] = [
    RarityDef {
        id: 0,
        key: "common",
        chance_bps: 6000,
        price_multiplier: 1,
        income_multiplier: 1,
    },
    RarityDef {
        id: 1,
        key: "rare",
        chance_bps: 2500,
        price_multiplier: 2,
        income_multiplier: 2,
    },
    RarityDef {
        id: 2,
        key: "epic",
        chance_bps: 1200,
        price_multiplier: 4,
        income_multiplier: 4,
    },
    RarityDef {
        id: 3,
        key: "legendary",
        chance_bps: 300,
        price_multiplier: 8,
        income_multiplier: 7,
    },
];

// Mutation table
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MutationDef {
    pub id: u8,
    pub key: &'static str,
    pub chance_bps: u16,
    pub income_multiplier: u32,
}

pub const MUTATION_COUNT: usize = 4;
pub const MUTATION_TOTAL_CHANCE_BPS: u16 = 10_000;
pub const MUTATION_NONE: u8 = 0;
pub const MUTATION_GOLD: u8 = 1;
pub const MUTATION_DIAMOND: u8 = 2;
pub const MUTATION_RAINBOW: u8 = 3;

pub const MUTATIONS: [MutationDef; MUTATION_COUNT] = [
    MutationDef {
        id: 0,
        key: "none",
        chance_bps: 8500,
        income_multiplier: 1,
    },
    MutationDef {
        id: 1,
        key: "gold",
        chance_bps: 1000,
        income_multiplier: 2,
    },
    MutationDef {
        id: 2,
        key: "diamond",
        chance_bps: 400,
        income_multiplier: 3,
    },
    MutationDef {
        id: 3,
        key: "rainbow",
        chance_bps: 100,
        income_multiplier: 5,
    },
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

pub const SPECIES_COUNT: usize = 12;
pub const SPECIES_TOTAL_SPAWN_WEIGHT: u32 = 100;
pub const SPECIES_PEBBLEHOG: u8 = 0;
pub const SPECIES_TOASTRAT: u8 = 1;
pub const SPECIES_MOPSY: u8 = 2;
pub const SPECIES_SNORKLET: u8 = 3;
pub const SPECIES_CACTOPUS: u8 = 4;
pub const SPECIES_WOBBLIN: u8 = 5;
pub const SPECIES_COUCHBEAR: u8 = 6;
pub const SPECIES_GLIMP: u8 = 7;
pub const SPECIES_BANANAUT: u8 = 8;
pub const SPECIES_FROGSWORTH: u8 = 9;
pub const SPECIES_SPRINKLE_SHARK: u8 = 10;
pub const SPECIES_QUACKAZOID: u8 = 11;

pub const SPECIES: [SpeciesDef; SPECIES_COUNT] = [
    SpeciesDef {
        id: 0,
        key: "pebblehog",
        base_price: 20,
        base_price_milli: 20_000,
        base_income_milli_per_sec: 600,
        spawn_weight: 18,
    },
    SpeciesDef {
        id: 1,
        key: "toastrat",
        base_price: 30,
        base_price_milli: 30_000,
        base_income_milli_per_sec: 900,
        spawn_weight: 16,
    },
    SpeciesDef {
        id: 2,
        key: "mopsy",
        base_price: 45,
        base_price_milli: 45_000,
        base_income_milli_per_sec: 1200,
        spawn_weight: 14,
    },
    SpeciesDef {
        id: 3,
        key: "snorklet",
        base_price: 60,
        base_price_milli: 60_000,
        base_income_milli_per_sec: 1800,
        spawn_weight: 12,
    },
    SpeciesDef {
        id: 4,
        key: "cactopus",
        base_price: 80,
        base_price_milli: 80_000,
        base_income_milli_per_sec: 2400,
        spawn_weight: 10,
    },
    SpeciesDef {
        id: 5,
        key: "wobblin",
        base_price: 110,
        base_price_milli: 110_000,
        base_income_milli_per_sec: 3000,
        spawn_weight: 8,
    },
    SpeciesDef {
        id: 6,
        key: "couchbear",
        base_price: 150,
        base_price_milli: 150_000,
        base_income_milli_per_sec: 4200,
        spawn_weight: 7,
    },
    SpeciesDef {
        id: 7,
        key: "glimp",
        base_price: 200,
        base_price_milli: 200_000,
        base_income_milli_per_sec: 5400,
        spawn_weight: 5,
    },
    SpeciesDef {
        id: 8,
        key: "bananaut",
        base_price: 260,
        base_price_milli: 260_000,
        base_income_milli_per_sec: 7200,
        spawn_weight: 4,
    },
    SpeciesDef {
        id: 9,
        key: "frogsworth",
        base_price: 340,
        base_price_milli: 340_000,
        base_income_milli_per_sec: 9000,
        spawn_weight: 3,
    },
    SpeciesDef {
        id: 10,
        key: "sprinkle_shark",
        base_price: 450,
        base_price_milli: 450_000,
        base_income_milli_per_sec: 12_000,
        spawn_weight: 2,
    },
    SpeciesDef {
        id: 11,
        key: "quackazoid",
        base_price: 600,
        base_price_milli: 600_000,
        base_income_milli_per_sec: 16_800,
        spawn_weight: 1,
    },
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
    /// Unit inward normal X component (`0` for north/south doors).
    pub inward_normal_x: i8,
    /// Unit inward normal Y component (`-1` for top bases, `+1` for bottom bases).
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

pub const PLAZA_TILE_RECT: RectTile = RectTile {
    x: 6,
    y: 9,
    w: 48,
    h: 22,
};

pub const PLAZA_PX_RECT: RectPx = RectPx {
    x: 192,
    y: 288,
    w: 1536,
    h: 704,
};

pub const BELT_TILE_RECT: RectTile = RectTile {
    x: 12,
    y: 19,
    w: 36,
    h: 2,
};

pub const BELT_PX_RECT: RectPx = RectPx {
    x: 384,
    y: 608,
    w: 1152,
    h: 64,
};

pub const BELT_START_PX: PointPx = PointPx { x: 400, y: 640 };
pub const BELT_END_PX: PointPx = PointPx { x: 1520, y: 640 };
pub const BELT_LENGTH_PX: u16 = 1120;

pub const BASES: [BaseDef; BASE_SLOT_COUNT] = [
    BaseDef {
        index: 0,
        is_top: true,
        tile_rect: RectTile {
            x: 8,
            y: 3,
            w: 8,
            h: 6,
        },
        px_rect: RectPx {
            x: 256,
            y: 96,
            w: 256,
            h: 192,
        },
        interior_tile_rect: RectTile {
            x: 9,
            y: 4,
            w: 6,
            h: 4,
        },
        interior_px_rect: RectPx {
            x: 288,
            y: 128,
            w: 192,
            h: 128,
        },
        spawn: PointPx { x: 384, y: 192 },
        kiosk: PointPx { x: 384, y: 144 },
        door: DoorDef {
            tile_rect: RectTile {
                x: 11,
                y: 8,
                w: 2,
                h: 1,
            },
            px_rect: RectPx {
                x: 352,
                y: 256,
                w: 64,
                h: 32,
            },
            line: DoorLinePx {
                x1: 352,
                y1: 272,
                x2: 416,
                y2: 272,
            },
            inward_normal_x: 0,
            inward_normal_y: -1,
            tiles: [PointTile { x: 11, y: 8 }, PointTile { x: 12, y: 8 }],
        },
        pedestals: [
            PedestalDef {
                index: 0,
                tile: PointTile { x: 10, y: 4 },
                px: PointPx { x: 336, y: 144 },
            },
            PedestalDef {
                index: 1,
                tile: PointTile { x: 13, y: 4 },
                px: PointPx { x: 432, y: 144 },
            },
            PedestalDef {
                index: 2,
                tile: PointTile { x: 9, y: 5 },
                px: PointPx { x: 304, y: 176 },
            },
            PedestalDef {
                index: 3,
                tile: PointTile { x: 14, y: 5 },
                px: PointPx { x: 464, y: 176 },
            },
            PedestalDef {
                index: 4,
                tile: PointTile { x: 9, y: 7 },
                px: PointPx { x: 304, y: 240 },
            },
            PedestalDef {
                index: 5,
                tile: PointTile { x: 14, y: 7 },
                px: PointPx { x: 464, y: 240 },
            },
        ],
    },
    BaseDef {
        index: 1,
        is_top: true,
        tile_rect: RectTile {
            x: 26,
            y: 3,
            w: 8,
            h: 6,
        },
        px_rect: RectPx {
            x: 832,
            y: 96,
            w: 256,
            h: 192,
        },
        interior_tile_rect: RectTile {
            x: 27,
            y: 4,
            w: 6,
            h: 4,
        },
        interior_px_rect: RectPx {
            x: 864,
            y: 128,
            w: 192,
            h: 128,
        },
        spawn: PointPx { x: 960, y: 192 },
        kiosk: PointPx { x: 960, y: 144 },
        door: DoorDef {
            tile_rect: RectTile {
                x: 29,
                y: 8,
                w: 2,
                h: 1,
            },
            px_rect: RectPx {
                x: 928,
                y: 256,
                w: 64,
                h: 32,
            },
            line: DoorLinePx {
                x1: 928,
                y1: 272,
                x2: 992,
                y2: 272,
            },
            inward_normal_x: 0,
            inward_normal_y: -1,
            tiles: [PointTile { x: 29, y: 8 }, PointTile { x: 30, y: 8 }],
        },
        pedestals: [
            PedestalDef {
                index: 0,
                tile: PointTile { x: 28, y: 4 },
                px: PointPx { x: 912, y: 144 },
            },
            PedestalDef {
                index: 1,
                tile: PointTile { x: 31, y: 4 },
                px: PointPx { x: 1008, y: 144 },
            },
            PedestalDef {
                index: 2,
                tile: PointTile { x: 27, y: 5 },
                px: PointPx { x: 880, y: 176 },
            },
            PedestalDef {
                index: 3,
                tile: PointTile { x: 32, y: 5 },
                px: PointPx { x: 1040, y: 176 },
            },
            PedestalDef {
                index: 4,
                tile: PointTile { x: 27, y: 7 },
                px: PointPx { x: 880, y: 240 },
            },
            PedestalDef {
                index: 5,
                tile: PointTile { x: 32, y: 7 },
                px: PointPx { x: 1040, y: 240 },
            },
        ],
    },
    BaseDef {
        index: 2,
        is_top: true,
        tile_rect: RectTile {
            x: 44,
            y: 3,
            w: 8,
            h: 6,
        },
        px_rect: RectPx {
            x: 1408,
            y: 96,
            w: 256,
            h: 192,
        },
        interior_tile_rect: RectTile {
            x: 45,
            y: 4,
            w: 6,
            h: 4,
        },
        interior_px_rect: RectPx {
            x: 1440,
            y: 128,
            w: 192,
            h: 128,
        },
        spawn: PointPx { x: 1536, y: 192 },
        kiosk: PointPx { x: 1536, y: 144 },
        door: DoorDef {
            tile_rect: RectTile {
                x: 47,
                y: 8,
                w: 2,
                h: 1,
            },
            px_rect: RectPx {
                x: 1504,
                y: 256,
                w: 64,
                h: 32,
            },
            line: DoorLinePx {
                x1: 1504,
                y1: 272,
                x2: 1568,
                y2: 272,
            },
            inward_normal_x: 0,
            inward_normal_y: -1,
            tiles: [PointTile { x: 47, y: 8 }, PointTile { x: 48, y: 8 }],
        },
        pedestals: [
            PedestalDef {
                index: 0,
                tile: PointTile { x: 46, y: 4 },
                px: PointPx { x: 1488, y: 144 },
            },
            PedestalDef {
                index: 1,
                tile: PointTile { x: 49, y: 4 },
                px: PointPx { x: 1584, y: 144 },
            },
            PedestalDef {
                index: 2,
                tile: PointTile { x: 45, y: 5 },
                px: PointPx { x: 1456, y: 176 },
            },
            PedestalDef {
                index: 3,
                tile: PointTile { x: 50, y: 5 },
                px: PointPx { x: 1616, y: 176 },
            },
            PedestalDef {
                index: 4,
                tile: PointTile { x: 45, y: 7 },
                px: PointPx { x: 1456, y: 240 },
            },
            PedestalDef {
                index: 5,
                tile: PointTile { x: 50, y: 7 },
                px: PointPx { x: 1616, y: 240 },
            },
        ],
    },
    BaseDef {
        index: 3,
        is_top: false,
        tile_rect: RectTile {
            x: 8,
            y: 31,
            w: 8,
            h: 6,
        },
        px_rect: RectPx {
            x: 256,
            y: 992,
            w: 256,
            h: 192,
        },
        interior_tile_rect: RectTile {
            x: 9,
            y: 32,
            w: 6,
            h: 4,
        },
        interior_px_rect: RectPx {
            x: 288,
            y: 1024,
            w: 192,
            h: 128,
        },
        spawn: PointPx { x: 384, y: 1088 },
        kiosk: PointPx { x: 384, y: 1136 },
        door: DoorDef {
            tile_rect: RectTile {
                x: 11,
                y: 31,
                w: 2,
                h: 1,
            },
            px_rect: RectPx {
                x: 352,
                y: 992,
                w: 64,
                h: 32,
            },
            line: DoorLinePx {
                x1: 352,
                y1: 1008,
                x2: 416,
                y2: 1008,
            },
            inward_normal_x: 0,
            inward_normal_y: 1,
            tiles: [PointTile { x: 11, y: 31 }, PointTile { x: 12, y: 31 }],
        },
        pedestals: [
            PedestalDef {
                index: 0,
                tile: PointTile { x: 10, y: 35 },
                px: PointPx { x: 336, y: 1136 },
            },
            PedestalDef {
                index: 1,
                tile: PointTile { x: 13, y: 35 },
                px: PointPx { x: 432, y: 1136 },
            },
            PedestalDef {
                index: 2,
                tile: PointTile { x: 9, y: 34 },
                px: PointPx { x: 304, y: 1104 },
            },
            PedestalDef {
                index: 3,
                tile: PointTile { x: 14, y: 34 },
                px: PointPx { x: 464, y: 1104 },
            },
            PedestalDef {
                index: 4,
                tile: PointTile { x: 9, y: 32 },
                px: PointPx { x: 304, y: 1040 },
            },
            PedestalDef {
                index: 5,
                tile: PointTile { x: 14, y: 32 },
                px: PointPx { x: 464, y: 1040 },
            },
        ],
    },
    BaseDef {
        index: 4,
        is_top: false,
        tile_rect: RectTile {
            x: 26,
            y: 31,
            w: 8,
            h: 6,
        },
        px_rect: RectPx {
            x: 832,
            y: 992,
            w: 256,
            h: 192,
        },
        interior_tile_rect: RectTile {
            x: 27,
            y: 32,
            w: 6,
            h: 4,
        },
        interior_px_rect: RectPx {
            x: 864,
            y: 1024,
            w: 192,
            h: 128,
        },
        spawn: PointPx { x: 960, y: 1088 },
        kiosk: PointPx { x: 960, y: 1136 },
        door: DoorDef {
            tile_rect: RectTile {
                x: 29,
                y: 31,
                w: 2,
                h: 1,
            },
            px_rect: RectPx {
                x: 928,
                y: 992,
                w: 64,
                h: 32,
            },
            line: DoorLinePx {
                x1: 928,
                y1: 1008,
                x2: 992,
                y2: 1008,
            },
            inward_normal_x: 0,
            inward_normal_y: 1,
            tiles: [PointTile { x: 29, y: 31 }, PointTile { x: 30, y: 31 }],
        },
        pedestals: [
            PedestalDef {
                index: 0,
                tile: PointTile { x: 28, y: 35 },
                px: PointPx { x: 912, y: 1136 },
            },
            PedestalDef {
                index: 1,
                tile: PointTile { x: 31, y: 35 },
                px: PointPx { x: 1008, y: 1136 },
            },
            PedestalDef {
                index: 2,
                tile: PointTile { x: 27, y: 34 },
                px: PointPx { x: 880, y: 1104 },
            },
            PedestalDef {
                index: 3,
                tile: PointTile { x: 32, y: 34 },
                px: PointPx { x: 1040, y: 1104 },
            },
            PedestalDef {
                index: 4,
                tile: PointTile { x: 27, y: 32 },
                px: PointPx { x: 880, y: 1040 },
            },
            PedestalDef {
                index: 5,
                tile: PointTile { x: 32, y: 32 },
                px: PointPx { x: 1040, y: 1040 },
            },
        ],
    },
    BaseDef {
        index: 5,
        is_top: false,
        tile_rect: RectTile {
            x: 44,
            y: 31,
            w: 8,
            h: 6,
        },
        px_rect: RectPx {
            x: 1408,
            y: 992,
            w: 256,
            h: 192,
        },
        interior_tile_rect: RectTile {
            x: 45,
            y: 32,
            w: 6,
            h: 4,
        },
        interior_px_rect: RectPx {
            x: 1440,
            y: 1024,
            w: 192,
            h: 128,
        },
        spawn: PointPx { x: 1536, y: 1088 },
        kiosk: PointPx { x: 1536, y: 1136 },
        door: DoorDef {
            tile_rect: RectTile {
                x: 47,
                y: 31,
                w: 2,
                h: 1,
            },
            px_rect: RectPx {
                x: 1504,
                y: 992,
                w: 64,
                h: 32,
            },
            line: DoorLinePx {
                x1: 1504,
                y1: 1008,
                x2: 1568,
                y2: 1008,
            },
            inward_normal_x: 0,
            inward_normal_y: 1,
            tiles: [PointTile { x: 47, y: 31 }, PointTile { x: 48, y: 31 }],
        },
        pedestals: [
            PedestalDef {
                index: 0,
                tile: PointTile { x: 46, y: 35 },
                px: PointPx { x: 1488, y: 1136 },
            },
            PedestalDef {
                index: 1,
                tile: PointTile { x: 49, y: 35 },
                px: PointPx { x: 1584, y: 1136 },
            },
            PedestalDef {
                index: 2,
                tile: PointTile { x: 45, y: 34 },
                px: PointPx { x: 1456, y: 1104 },
            },
            PedestalDef {
                index: 3,
                tile: PointTile { x: 50, y: 34 },
                px: PointPx { x: 1616, y: 1104 },
            },
            PedestalDef {
                index: 4,
                tile: PointTile { x: 45, y: 32 },
                px: PointPx { x: 1456, y: 1040 },
            },
            PedestalDef {
                index: 5,
                tile: PointTile { x: 50, y: 32 },
                px: PointPx { x: 1616, y: 1040 },
            },
        ],
    },
];

// Wall collision bitmap
/// Wall bitmap width in tiles (matches `GRID_WIDTH_TILES`).
pub const WALL_BITMAP_WIDTH: u16 = 60;
/// Wall bitmap height in tiles (matches `GRID_HEIGHT_TILES`).
pub const WALL_BITMAP_HEIGHT: u16 = 40;
/// Total tile bits in `WALL_BITMAP` (`WALL_BITMAP_WIDTH * WALL_BITMAP_HEIGHT`).
pub const WALL_BITMAP_BIT_COUNT: usize = 2400;
/// Total bytes in `WALL_BITMAP` (`ceil(WALL_BITMAP_BIT_COUNT / 8)`).
pub const WALL_BITMAP_BYTE_COUNT: usize = 300;

/// Packed static wall collision bitmap from `packages/shared/map/arena.json`.
///
/// Encoding:
/// - Row-major tile order: `bit_index = ty * WALL_BITMAP_WIDTH + tx`,
///   where `tx in 0..WALL_BITMAP_WIDTH` (+x East) and `ty in 0..WALL_BITMAP_HEIGHT` (+y South).
/// - LSB-first bit order within each byte:
///   `byte_index = bit_index >> 3`, `bit_offset = bit_index & 7`.
/// - Bit value `1` = solid static wall, `0` = statically walkable.
pub const WALL_BITMAP: [u8; WALL_BITMAP_BYTE_COUNT] = [
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0xf0, 0x0f, 0xc0, 0x3f, 0x00, 0xff, 0x80, 0x01, 0x81,
    0x00, 0x04, 0x02, 0x10, 0x08, 0x18, 0x10, 0x08, 0x40, 0x20, 0x00, 0x81, 0x80, 0x01, 0x81, 0x00,
    0x04, 0x02, 0x10, 0x08, 0x18, 0x10, 0x08, 0x40, 0x20, 0x00, 0x81, 0x80, 0x01, 0xe7, 0x00, 0x9c,
    0x03, 0x70, 0x0e, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x80, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x70, 0x0e, 0xc0, 0x39, 0x00, 0xe7, 0x80,
    0x01, 0x81, 0x00, 0x04, 0x02, 0x10, 0x08, 0x18, 0x10, 0x08, 0x40, 0x20, 0x00, 0x81, 0x80, 0x01,
    0x81, 0x00, 0x04, 0x02, 0x10, 0x08, 0x18, 0x10, 0x08, 0x40, 0x20, 0x00, 0x81, 0x80, 0x01, 0xff,
    0x00, 0xfc, 0x03, 0xf0, 0x0f, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0xf8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];

/// Returns `true` if tile `(tx, ty)` is a solid static wall or out of arena bounds.
pub const fn is_wall_tile(tx: u16, ty: u16) -> bool {
    if tx >= WALL_BITMAP_WIDTH || ty >= WALL_BITMAP_HEIGHT {
        return true;
    }
    let idx = (ty as usize) * (WALL_BITMAP_WIDTH as usize) + (tx as usize);
    ((WALL_BITMAP[idx >> 3] >> (idx & 7)) & 1) == 1
}

/// Returns `true` if world pixel `(px, py)` lies inside a solid static wall or out of bounds.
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
