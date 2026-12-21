"""Contract-backed configuration and arena map loader for Snatchers economy simulation.

Reads `packages/shared/game-config.json`, validates it against
`packages/shared/game-config.schema.json` and the semantic invariants in
`packages/shared/codegen/validate.ts`, and loads real arena geometry from
`packages/shared/map/arena.json`.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = REPO_ROOT / "packages" / "shared" / "game-config.json"
DEFAULT_SCHEMA_PATH = REPO_ROOT / "packages" / "shared" / "game-config.schema.json"
DEFAULT_ARENA_PATH = REPO_ROOT / "packages" / "shared" / "map" / "arena.json"


@dataclass(frozen=True, slots=True)
class RarityDef:
    id: int
    key: str
    name: str
    chance_pct: float
    price_multiplier: int
    income_multiplier: int


@dataclass(frozen=True, slots=True)
class MutationDef:
    id: int
    key: str
    name: str
    chance_pct: float
    income_multiplier: int


@dataclass(frozen=True, slots=True)
class SpeciesDef:
    id: int
    key: str
    name: str
    base_price: int
    base_income_per_sec: float
    spawn_weight: int


@dataclass(frozen=True, slots=True)
class GameConfig:
    raw: dict[str, Any]
    version: int
    # Timing
    er_slot_time_ms: int
    crank_interval_ms: int
    # Session
    min_players: int
    max_players: int
    round_duration_s: float
    net_worth_includes_carried: bool
    # Map
    world_width_px: int
    world_height_px: int
    tile_size_px: int
    base_slot_count: int
    pedestals_per_base: int
    # Movement
    base_speed_px_per_sec: float
    carrying_speed_px_per_sec: float
    carrying_speed_ratio: float
    client_send_interval_s: float
    max_step_px: int
    # Conveyor
    spawn_interval_s: float
    ride_duration_s: float
    max_visible_items: int
    # Economy
    cash_scale: int
    starting_cash: float
    income_settle_interval_s: float
    bank_value_rate: float
    mutation_affects_buy_price: bool
    carried_earns_income: bool
    # Tables
    rarities: tuple[RarityDef, ...]
    mutations: tuple[MutationDef, ...]
    species: tuple[SpeciesDef, ...]
    # Precomputed cumulative probability weights for fast sampling
    rarity_cum_weights: tuple[float, ...]
    mutation_cum_weights: tuple[float, ...]
    species_cum_weights: tuple[float, ...]
    # Stealing
    tag_range_px: float
    tag_stun_duration_s: float
    max_carried_creatures: int
    only_original_owner_can_tag: bool
    # Door lock
    lock_duration_s: float
    lock_recharge_s: float
    lock_expels_intruders: bool
    lock_remote_activation: bool
    # Insurance
    insurance_cost: float
    insurance_duration_s: float
    insurance_pedestals_per_purchase: int
    insurance_payout_bank_value_rate: float
    # Bots
    first_human_raid_within_s: float

    def calc_price(self, species_id: int, rarity_id: int, mutation_id: int) -> float:
        sp = self.species[species_id]
        ra = self.rarities[rarity_id]
        price = float(sp.base_price * ra.price_multiplier)
        if self.mutation_affects_buy_price:
            price *= self.mutations[mutation_id].income_multiplier
        return price

    def calc_income_per_sec(
        self, species_id: int, rarity_id: int, mutation_id: int
    ) -> float:
        sp = self.species[species_id]
        ra = self.rarities[rarity_id]
        mu = self.mutations[mutation_id]
        return sp.base_income_per_sec * ra.income_multiplier * mu.income_multiplier

    def calc_bank_value(
        self, species_id: int, rarity_id: int, mutation_id: int
    ) -> float:
        sp = self.species[species_id]
        ra = self.rarities[rarity_id]
        mu = self.mutations[mutation_id]
        return (
            sp.base_price
            * ra.price_multiplier
            * mu.income_multiplier
            * self.bank_value_rate
        )


@dataclass(frozen=True, slots=True)
class Rect:
    x: float
    y: float
    w: float
    h: float

    def contains(self, px: float, py: float) -> bool:
        return self.x <= px <= self.x + self.w and self.y <= py <= self.y + self.h


@dataclass(frozen=True, slots=True)
class BaseGeometry:
    index: int
    side: str
    outer_rect: Rect
    interior_rect: Rect
    spawn: tuple[float, float]
    kiosk: tuple[float, float]
    door_x1: float
    door_x2: float
    door_y: float
    door_center: tuple[float, float]
    inward_normal_y: float  # -1 for top, +1 for bottom
    outer_threshold: tuple[float, float]
    inner_threshold: tuple[float, float]
    pedestals: tuple[tuple[float, float], ...]


@dataclass(frozen=True, slots=True)
class BeltGeometry:
    start_x: float
    start_y: float
    end_x: float
    end_y: float
    length_px: float
    px_rect: Rect

    def position_at_fraction(self, frac: float) -> tuple[float, float]:
        clamped = 0.0 if frac < 0.0 else (1.0 if frac > 1.0 else frac)
        return (self.start_x + clamped * self.length_px, self.start_y)


@dataclass(frozen=True, slots=True)
class ArenaMap:
    tile_size: int
    width_tiles: int
    height_tiles: int
    width_px: int
    height_px: int
    wall_bytes: tuple[int, ...]
    plaza_rect: Rect
    bases: tuple[BaseGeometry, ...]
    belt: BeltGeometry
    # Precomputed door-to-door distances (through outer thresholds in plaza)
    door_to_door_dist: tuple[tuple[float, ...], ...]

    def is_wall_tile(self, tx: int, ty: int) -> bool:
        if tx < 0 or ty < 0 or tx >= self.width_tiles or ty >= self.height_tiles:
            return True
        idx = ty * self.width_tiles + tx
        return ((self.wall_bytes[idx >> 3] >> (idx & 7)) & 1) == 1

    def is_wall_px(self, px: float, py: float) -> bool:
        tx = int(math.floor(px / self.tile_size))
        ty = int(math.floor(py / self.tile_size))
        return self.is_wall_tile(tx, ty)

    def base_containing_point(self, px: float, py: float) -> int:
        """Return base index if (px, py) is inside a base's outer footprint, else -1."""
        for b in self.bases:
            if b.outer_rect.contains(px, py):
                return b.index
        return -1

    def is_inside_base_interior(self, base_idx: int, px: float, py: float) -> bool:
        b = self.bases[base_idx]
        if b.inward_normal_y < 0:
            return b.outer_rect.x <= px <= b.outer_rect.x + b.outer_rect.w and py <= b.door_y
        return b.outer_rect.x <= px <= b.outer_rect.x + b.outer_rect.w and py >= b.door_y

    def crossed_door_inward(
        self, base_idx: int, x0: float, y0: float, x1: float, y1: float
    ) -> bool:
        """Exact base-line inward crossing rule from packages/shared/map/README.md."""
        b = self.bases[base_idx]
        dy = b.inward_normal_y
        if dy < 0:
            # Top base: y > door_y -> y <= door_y
            if not (y0 > b.door_y and y1 <= b.door_y):
                return False
            t = (b.door_y - y0) / (y1 - y0)
        else:
            # Bottom base: y < door_y -> y >= door_y
            if not (y0 < b.door_y and y1 >= b.door_y):
                return False
            t = (b.door_y - y0) / (y1 - y0)
        cross_x = x0 + t * (x1 - x0)
        return b.door_x1 <= cross_x <= b.door_x2

    def path_distance(
        self,
        x0: float,
        y0: float,
        x1: float,
        y1: float,
        src_base: int = -2,
        dst_base: int = -2,
    ) -> float:
        """Wall-respecting path distance between two points via base door thresholds."""
        if src_base == -2:
            src_base = self.base_containing_point(x0, y0)
        if dst_base == -2:
            dst_base = self.base_containing_point(x1, y1)
        if src_base == dst_base:
            return math.hypot(x1 - x0, y1 - y0)

        dist = 0.0
        cx, cy = x0, y0
        if src_base >= 0:
            b_src = self.bases[src_base]
            dx_c, dy_c = b_src.door_center
            ox, oy = b_src.outer_threshold
            dist += math.hypot(dx_c - cx, dy_c - cy) + math.hypot(ox - dx_c, oy - dy_c)
            cx, cy = ox, oy

        if dst_base >= 0:
            b_dst = self.bases[dst_base]
            ox, oy = b_dst.outer_threshold
            dx_c, dy_c = b_dst.door_center
            dist += (
                math.hypot(ox - cx, oy - cy)
                + math.hypot(dx_c - ox, dy_c - oy)
                + math.hypot(x1 - dx_c, y1 - dy_c)
            )
            return dist

        return dist + math.hypot(x1 - cx, y1 - cy)


def validate_config_semantics(raw: dict[str, Any]) -> list[str]:
    """Mirror semantic invariants from packages/shared/codegen/validate.ts."""
    errors: list[str] = []

    if raw["session"]["minPlayers"] > raw["session"]["maxPlayers"]:
        errors.append("session.minPlayers must be <= session.maxPlayers")
    if raw["session"]["maxPlayers"] > raw["map"]["baseSlotCount"]:
        errors.append("session.maxPlayers must be <= map.baseSlotCount")

    m = raw["map"]
    if m["worldWidthPx"] != m["gridWidthTiles"] * m["tileSizePx"]:
        errors.append("map.worldWidthPx mismatch")
    if m["worldHeightPx"] != m["gridHeightTiles"] * m["tileSizePx"]:
        errors.append("map.worldHeightPx mismatch")
    if m["baseTopCount"] + m["baseBottomCount"] != m["baseSlotCount"]:
        errors.append("map.baseTopCount + baseBottomCount != baseSlotCount")
    max_door = m["baseWidthTiles"] - 2 * m["baseWallThicknessTiles"]
    if m["doorWidthTiles"] > max_door:
        errors.append("map.doorWidthTiles exceeds base interior width")

    mv = raw["movement"]
    expected_carry = mv["baseSpeedPxPerSec"] * mv["carryingSpeedRatio"]
    if abs(expected_carry - mv["carryingSpeedPxPerSec"]) > 1e-6:
        errors.append(
            f"movement.carryingSpeedPxPerSec ({mv['carryingSpeedPxPerSec']}) "
            f"must equal baseSpeedPxPerSec * carryingSpeedRatio ({expected_carry})"
        )
    if abs(mv["clientSendRateHz"] * mv["clientSendIntervalMs"] - 1000) > 1e-6:
        errors.append("movement.clientSendRateHz * clientSendIntervalMs must equal 1000")

    conv = raw["conveyor"]
    if conv["rideDurationMs"] < conv["spawnIntervalMs"]:
        errors.append("conveyor.rideDurationMs must be >= spawnIntervalMs")

    if raw["economy"]["incomeSettleIntervalMs"] % raw["timing"]["crankIntervalMs"] != 0:
        errors.append("economy.incomeSettleIntervalMs must be a multiple of crankIntervalMs")

    cash_scale = raw["economy"]["cashScale"]

    def check_milli(path: str, val: float) -> None:
        scaled = val * cash_scale
        if abs(scaled - round(scaled)) > 1e-6:
            errors.append(f"{path}: {val} * {cash_scale} must be an exact integer")

    check_milli("economy.startingCash", raw["economy"]["startingCash"])
    check_milli("insurance.cost", raw["insurance"]["cost"])

    for table_name in ("rarities", "mutations", "species"):
        seen_keys: set[str] = set()
        for idx, item in enumerate(raw[table_name]):
            if item["id"] != idx:
                errors.append(f"{table_name}[{idx}].id must be contiguous ({idx})")
            if item["key"] in seen_keys:
                errors.append(f"{table_name}[{idx}].key duplicate: {item['key']}")
            seen_keys.add(item["key"])

    for table_name in ("rarities", "mutations"):
        pct_sum = 0.0
        bps_sum = 0
        for idx, item in enumerate(raw[table_name]):
            bps = item["chancePct"] * 100
            if abs(bps - round(bps)) > 1e-6:
                errors.append(f"{table_name}[{idx}].chancePct not integer bps")
            pct_sum += item["chancePct"]
            bps_sum += round(bps)
        if abs(pct_sum - 100.0) > 1e-6 or bps_sum != 10000:
            errors.append(f"{table_name} chancePct must sum to 100 (got {pct_sum})")

    total_weight = 0
    for idx, sp in enumerate(raw["species"]):
        total_weight += sp["spawnWeight"]
        check_milli(f"species[{idx}].basePrice", sp["basePrice"])
        check_milli(f"species[{idx}].baseIncomePerSec", sp["baseIncomePerSec"])
    if total_weight <= 0:
        errors.append("species total spawnWeight must be > 0")

    if raw["bots"]["defaultDifficulty"] not in raw["bots"]["difficulties"]:
        errors.append("bots.defaultDifficulty not in bots.difficulties")

    return errors


def validate_config_against_schema(
    raw: dict[str, Any], schema_path: Path = DEFAULT_SCHEMA_PATH
) -> list[str]:
    """Validate raw config dict against game-config.schema.json + semantic rules."""
    errors: list[str] = []
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    try:
        from jsonschema import Draft7Validator

        validator = Draft7Validator(schema)
        for err in sorted(validator.iter_errors(raw), key=lambda e: list(e.path)):
            loc = ".".join(str(p) for p in err.path) or "$"
            errors.append(f"schema[{loc}]: {err.message}")
    except ImportError:
        errors.append("jsonschema package is required for schema validation")

    if not errors:
        errors.extend(validate_config_semantics(raw))
    return errors


def _cum_weights(weights: list[float]) -> tuple[float, ...]:
    total = 0.0
    out: list[float] = []
    for w in weights:
        total += w
        out.append(total)
    return tuple(out)


def load_game_config(
    config_path: Path = DEFAULT_CONFIG_PATH,
    schema_path: Path = DEFAULT_SCHEMA_PATH,
    validate: bool = True,
) -> GameConfig:
    raw = json.loads(config_path.read_text(encoding="utf-8"))
    if validate:
        errors = validate_config_against_schema(raw, schema_path)
        if errors:
            raise ValueError(
                f"Invalid game config {config_path}:\n" + "\n".join(f"  - {e}" for e in errors)
            )

    rarities = tuple(
        RarityDef(
            id=r["id"],
            key=r["key"],
            name=r["name"],
            chance_pct=float(r["chancePct"]),
            price_multiplier=int(r["priceMultiplier"]),
            income_multiplier=int(r["incomeMultiplier"]),
        )
        for r in raw["rarities"]
    )
    mutations = tuple(
        MutationDef(
            id=m["id"],
            key=m["key"],
            name=m["name"],
            chance_pct=float(m["chancePct"]),
            income_multiplier=int(m["incomeMultiplier"]),
        )
        for m in raw["mutations"]
    )
    species = tuple(
        SpeciesDef(
            id=s["id"],
            key=s["key"],
            name=s["name"],
            base_price=int(s["basePrice"]),
            base_income_per_sec=float(s["baseIncomePerSec"]),
            spawn_weight=int(s["spawnWeight"]),
        )
        for s in raw["species"]
    )

    return GameConfig(
        raw=raw,
        version=int(raw["version"]),
        er_slot_time_ms=int(raw["timing"]["erSlotTimeMs"]),
        crank_interval_ms=int(raw["timing"]["crankIntervalMs"]),
        min_players=int(raw["session"]["minPlayers"]),
        max_players=int(raw["session"]["maxPlayers"]),
        round_duration_s=raw["session"]["roundDurationMs"] / 1000.0,
        net_worth_includes_carried=bool(raw["session"]["netWorthIncludesCarried"]),
        world_width_px=int(raw["map"]["worldWidthPx"]),
        world_height_px=int(raw["map"]["worldHeightPx"]),
        tile_size_px=int(raw["map"]["tileSizePx"]),
        base_slot_count=int(raw["map"]["baseSlotCount"]),
        pedestals_per_base=int(raw["map"]["pedestalsPerBase"]),
        base_speed_px_per_sec=float(raw["movement"]["baseSpeedPxPerSec"]),
        carrying_speed_px_per_sec=float(raw["movement"]["carryingSpeedPxPerSec"]),
        carrying_speed_ratio=float(raw["movement"]["carryingSpeedRatio"]),
        client_send_interval_s=raw["movement"]["clientSendIntervalMs"] / 1000.0,
        max_step_px=int(raw["movement"]["maxStepPx"]),
        spawn_interval_s=raw["conveyor"]["spawnIntervalMs"] / 1000.0,
        ride_duration_s=raw["conveyor"]["rideDurationMs"] / 1000.0,
        max_visible_items=int(raw["conveyor"]["maxVisibleItems"]),
        cash_scale=int(raw["economy"]["cashScale"]),
        starting_cash=float(raw["economy"]["startingCash"]),
        income_settle_interval_s=raw["economy"]["incomeSettleIntervalMs"] / 1000.0,
        bank_value_rate=raw["economy"]["bankValueRatePct"] / 100.0,
        mutation_affects_buy_price=bool(raw["economy"]["mutationAffectsBuyPrice"]),
        carried_earns_income=bool(raw["economy"]["carriedEarnsIncome"]),
        rarities=rarities,
        mutations=mutations,
        species=species,
        rarity_cum_weights=_cum_weights([r.chance_pct for r in rarities]),
        mutation_cum_weights=_cum_weights([m.chance_pct for m in mutations]),
        species_cum_weights=_cum_weights([float(s.spawn_weight) for s in species]),
        tag_range_px=float(raw["stealing"]["tagRangePx"]),
        tag_stun_duration_s=raw["stealing"]["tagStunDurationMs"] / 1000.0,
        max_carried_creatures=int(raw["stealing"]["maxCarriedCreatures"]),
        only_original_owner_can_tag=bool(raw["stealing"]["onlyOriginalOwnerCanTag"]),
        lock_duration_s=raw["doorLock"]["durationMs"] / 1000.0,
        lock_recharge_s=raw["doorLock"]["rechargeMs"] / 1000.0,
        lock_expels_intruders=bool(raw["doorLock"]["expelsIntruders"]),
        lock_remote_activation=bool(raw["doorLock"]["remoteActivation"]),
        insurance_cost=float(raw["insurance"]["cost"]),
        insurance_duration_s=raw["insurance"]["durationMs"] / 1000.0,
        insurance_pedestals_per_purchase=int(raw["insurance"]["pedestalsPerPurchase"]),
        insurance_payout_bank_value_rate=raw["insurance"]["payoutBankValuePct"] / 100.0,
        first_human_raid_within_s=raw["bots"]["firstHumanRaidWithinMs"] / 1000.0,
    )


def load_arena_map(arena_path: Path = DEFAULT_ARENA_PATH) -> ArenaMap:
    raw = json.loads(arena_path.read_text(encoding="utf-8"))
    tile_size = int(raw["tileSize"])
    width_tiles = int(raw["widthTiles"])
    height_tiles = int(raw["heightTiles"])
    wall_bytes = tuple(int(b) for b in raw["wallBitmap"]["bytes"])

    def _rect(d: dict[str, Any]) -> Rect:
        return Rect(float(d["x"]), float(d["y"]), float(d["w"]), float(d["h"]))

    plaza_rect = _rect(raw["plaza"]["pxRect"])

    bases: list[BaseGeometry] = []
    for b in sorted(raw["bases"], key=lambda item: item["index"]):
        line = b["door"]["line"]
        inward_y = float(b["door"]["inwardNormal"]["y"])
        door_cx = 0.5 * (float(line["x1"]) + float(line["x2"]))
        door_cy = float(line["y1"])
        # Place outer threshold 1 full tile outside the door line (strictly in open plaza)
        # and inner threshold 1 full tile inside the door line (strictly inside interior).
        outer_thresh = (door_cx, door_cy - inward_y * tile_size)
        inner_thresh = (door_cx, door_cy + inward_y * tile_size)
        pedestals = tuple(
            (float(p["px"]["x"]), float(p["px"]["y"]))
            for p in sorted(b["pedestals"], key=lambda item: item["index"])
        )
        bases.append(
            BaseGeometry(
                index=int(b["index"]),
                side=str(b["side"]),
                outer_rect=_rect(b["pxRect"]),
                interior_rect=_rect(b["interiorPxRect"]),
                spawn=(float(b["spawn"]["x"]), float(b["spawn"]["y"])),
                kiosk=(float(b["kiosk"]["x"]), float(b["kiosk"]["y"])),
                door_x1=float(line["x1"]),
                door_x2=float(line["x2"]),
                door_y=door_cy,
                door_center=(door_cx, door_cy),
                inward_normal_y=inward_y,
                outer_threshold=outer_thresh,
                inner_threshold=inner_thresh,
                pedestals=pedestals,
            )
        )

    belt_raw = raw["belt"]
    belt = BeltGeometry(
        start_x=float(belt_raw["startPx"]["x"]),
        start_y=float(belt_raw["startPx"]["y"]),
        end_x=float(belt_raw["endPx"]["x"]),
        end_y=float(belt_raw["endPx"]["y"]),
        length_px=float(belt_raw["lengthPx"]),
        px_rect=_rect(belt_raw["pxRect"]),
    )

    door_dists: list[tuple[float, ...]] = []
    for bi in bases:
        row: list[float] = []
        for bj in bases:
            if bi.index == bj.index:
                row.append(0.0)
            else:
                d = (
                    math.hypot(
                        bi.outer_threshold[0] - bi.door_center[0],
                        bi.outer_threshold[1] - bi.door_center[1],
                    )
                    + math.hypot(
                        bj.outer_threshold[0] - bi.outer_threshold[0],
                        bj.outer_threshold[1] - bi.outer_threshold[1],
                    )
                    + math.hypot(
                        bj.door_center[0] - bj.outer_threshold[0],
                        bj.door_center[1] - bj.outer_threshold[1],
                    )
                )
                row.append(d)
        door_dists.append(tuple(row))

    arena = ArenaMap(
        tile_size=tile_size,
        width_tiles=width_tiles,
        height_tiles=height_tiles,
        width_px=int(raw["widthPx"]),
        height_px=int(raw["heightPx"]),
        wall_bytes=wall_bytes,
        plaza_rect=plaza_rect,
        bases=tuple(bases),
        belt=belt,
        door_to_door_dist=tuple(door_dists),
    )

    # Verify walkability invariants against real wallBitmap
    for b in arena.bases:
        for label, pt in [
            ("spawn", b.spawn),
            ("kiosk", b.kiosk),
            ("door_center", b.door_center),
            ("outer_threshold", b.outer_threshold),
            ("inner_threshold", b.inner_threshold),
        ]:
            if arena.is_wall_px(pt[0], pt[1]):
                raise ValueError(f"Base {b.index} {label} {pt} lies inside a wall tile")
        for pidx, ppt in enumerate(b.pedestals):
            if arena.is_wall_px(ppt[0], ppt[1]):
                raise ValueError(f"Base {b.index} pedestal {pidx} {ppt} lies inside a wall tile")

    # Verify entire plaza is free of static walls so straight-line plaza routing is exact
    px_tx0 = int(plaza_rect.x // tile_size)
    px_ty0 = int(plaza_rect.y // tile_size)
    px_tx1 = int((plaza_rect.x + plaza_rect.w) // tile_size)
    px_ty1 = int((plaza_rect.y + plaza_rect.h) // tile_size)
    for ty in range(px_ty0, px_ty1):
        for tx in range(px_tx0, px_tx1):
            if arena.is_wall_tile(tx, ty):
                raise ValueError(f"Unexpected static wall inside plaza at tile ({tx}, {ty})")

    return arena
