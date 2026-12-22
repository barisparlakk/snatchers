"""Discrete-time Monte-Carlo simulator for Snatchers rounds.

Models the rules in docs/GAME_DESIGN.md using real arena geometry from
packages/shared/map/arena.json and parameters from packages/shared/game-config.json.
"""

from __future__ import annotations

import bisect
import math
import random
from dataclasses import dataclass, field

from sim.config import ArenaMap, BeltGeometry, GameConfig

INTERACT_RANGE_PX = 48.0  # 1.5 tiles (buy / grab / kiosk radius); the program enforces 40
DEFAULT_DT_S = 0.25  # 4 Hz simulation step; exact divisor of 1s crank and 1.5s stun
# "live" is what crank_tick.rs does: "center" at the belt's full speed, so a ride takes half as long.
BELT_MODES: tuple[str, ...] = ("ltr", "alternating", "center", "live")
DEFAULT_BELT_MODE = "ltr"


def belt_item_endpoints(
    belt: BeltGeometry, belt_mode: str, spawn_idx: int
) -> tuple[float, float]:
    """Return (start_x, end_x) for a conveyor spawn given belt_mode and 0-based spawn_idx."""
    if belt_mode == "ltr":
        return (belt.start_x, belt.end_x)
    if belt_mode == "alternating":
        if spawn_idx % 2 == 0:
            return (belt.start_x, belt.end_x)
        return (belt.end_x, belt.start_x)
    if belt_mode in ("center", "live"):
        mid_x = 0.5 * (belt.start_x + belt.end_x)
        if spawn_idx % 2 == 0:
            return (mid_x, belt.end_x)
        return (mid_x, belt.start_x)
    raise ValueError(f"Unknown belt_mode {belt_mode!r}; expected one of {BELT_MODES}")


def belt_ride_s(cfg: GameConfig, belt_mode: str) -> float:
    """Seconds between a spawn and the end of the belt."""
    return cfg.ride_duration_s * (0.5 if belt_mode == "live" else 1.0)


@dataclass(frozen=True, slots=True)
class Archetype:
    name: str
    raid_affinity: float  # Multiplier on raid utility vs buying
    raid_risk_tolerance: float  # Min estimated escape probability required to raid
    insure_ratio: float  # Insure pedestal if bank_value >= insurance_cost * insure_ratio
    insure_cash_buffer: float  # Minimum cash to keep after buying insurance
    lock_min_bank_value: float  # Min total pedestal bank value before locking proactively
    lock_threat_radius_px: float  # Reactive lock trigger distance from own door
    reaction_delay_s: float  # Delay before owner reacts to a grab alert
    value_horizon_s: float  # Remaining-time horizon for evaluating income vs bank value
    legendary_hype: float  # Extra utility weight on Legendary spawns / steals
    save_bias: float  # Higher = more willing to save cash for expensive spawns
    patrol_belt_bias: float  # 0 = hover near own door, 1 = hover near belt


ARCHETYPES: tuple[Archetype, ...] = (
    Archetype(
        name="balanced",
        raid_affinity=1.15,
        raid_risk_tolerance=0.32,
        insure_ratio=1.6,
        insure_cash_buffer=40.0,
        lock_min_bank_value=75.0,
        lock_threat_radius_px=340.0,
        reaction_delay_s=0.65,
        value_horizon_s=95.0,
        legendary_hype=1.8,
        save_bias=0.35,
        patrol_belt_bias=0.55,
    ),
    Archetype(
        name="raider",
        raid_affinity=1.80,
        raid_risk_tolerance=0.22,
        insure_ratio=2.4,
        insure_cash_buffer=60.0,
        lock_min_bank_value=95.0,
        lock_threat_radius_px=300.0,
        reaction_delay_s=0.55,
        value_horizon_s=85.0,
        legendary_hype=2.1,
        save_bias=0.20,
        patrol_belt_bias=0.50,
    ),
    Archetype(
        name="farmer",
        raid_affinity=0.75,
        raid_risk_tolerance=0.45,
        insure_ratio=1.35,
        insure_cash_buffer=35.0,
        lock_min_bank_value=55.0,
        lock_threat_radius_px=380.0,
        reaction_delay_s=0.70,
        value_horizon_s=115.0,
        legendary_hype=1.7,
        save_bias=0.30,
        patrol_belt_bias=0.85,
    ),
    Archetype(
        name="bandit",
        raid_affinity=1.60,
        raid_risk_tolerance=0.28,
        insure_ratio=2.0,
        insure_cash_buffer=50.0,
        lock_min_bank_value=85.0,
        lock_threat_radius_px=320.0,
        reaction_delay_s=0.65,
        value_horizon_s=80.0,
        legendary_hype=2.2,
        save_bias=0.25,
        patrol_belt_bias=0.55,
    ),
    Archetype(
        name="turtle",
        raid_affinity=0.85,
        raid_risk_tolerance=0.42,
        insure_ratio=1.25,
        insure_cash_buffer=30.0,
        lock_min_bank_value=45.0,
        lock_threat_radius_px=420.0,
        reaction_delay_s=0.45,
        value_horizon_s=110.0,
        legendary_hype=1.5,
        save_bias=0.40,
        patrol_belt_bias=0.30,
    ),
    Archetype(
        name="whale_hunter",
        raid_affinity=1.35,
        raid_risk_tolerance=0.30,
        insure_ratio=1.5,
        insure_cash_buffer=45.0,
        lock_min_bank_value=80.0,
        lock_threat_radius_px=360.0,
        reaction_delay_s=0.60,
        value_horizon_s=105.0,
        legendary_hype=2.6,
        save_bias=0.60,
        patrol_belt_bias=0.75,
    ),
)


@dataclass(slots=True)
class Creature:
    cid: int
    species_id: int
    rarity_id: int
    mutation_id: int
    price: float
    income_per_sec: float
    bank_value: float
    original_buyer: int = -1
    steal_count: int = 0


@dataclass(slots=True)
class BeltItem:
    creature: Creature
    spawn_time: float
    expire_time: float
    start_x: float
    end_x: float
    y: float

    def position_at_fraction(self, frac: float) -> tuple[float, float]:
        clamped = 0.0 if frac < 0.0 else (1.0 if frac > 1.0 else frac)
        return (self.start_x + clamped * (self.end_x - self.start_x), self.y)

    def position_at_time(self, t: float) -> tuple[float, float]:
        dur = self.expire_time - self.spawn_time
        if dur <= 0.0:
            return (self.end_x, self.y)
        return self.position_at_fraction((t - self.spawn_time) / dur)


@dataclass(slots=True)
class CarriedState:
    creature: Creature
    kind: str  # "bought" | "stolen"
    from_base: int
    from_pedestal: int
    grab_time: float


@dataclass(slots=True)
class BaseState:
    base_idx: int
    pedestals: list[Creature | None]
    insured_until: list[float]
    lock_until: float = 0.0
    lock_ready_at: float = 0.0
    locked_time_s: float = 0.0

    def first_free_pedestal(self) -> int | None:
        for i, c in enumerate(self.pedestals):
            if c is None:
                return i
        return None

    def occupied_count(self) -> int:
        n = 0
        for c in self.pedestals:
            if c is not None:
                n += 1
        return n

    def total_bank_value(self) -> float:
        total = 0.0
        for c in self.pedestals:
            if c is not None:
                total += c.bank_value
        return total

    def total_income_per_sec(self) -> float:
        total = 0.0
        for c in self.pedestals:
            if c is not None:
                total += c.income_per_sec
        return total

    def weakest_pedestal(self, remaining_s: float) -> tuple[int, float]:
        best_idx = -1
        lowest_val = float("inf")
        eff_s = remaining_s if remaining_s < 90.0 else 90.0
        for i, c in enumerate(self.pedestals):
            if c is not None:
                v = c.bank_value + c.income_per_sec * eff_s
                if v < lowest_val:
                    lowest_val = v
                    best_idx = i
        return best_idx, lowest_val


@dataclass(slots=True)
class PlayerState:
    idx: int
    archetype: Archetype
    x: float
    y: float
    x0: float
    y0: float
    cash: float
    carrying: CarriedState | None = None
    stunned_until: float = 0.0
    intent: str = "idle"
    target_x: float = 0.0
    target_y: float = 0.0
    target_belt_cid: int = -1
    target_base: int = -1
    target_pedestal: int = -1
    alert_react_at: float = 0.0
    rethink_at: float = 0.0
    raid_cooldown_until: list[float] = field(default_factory=list)
    # Counters
    buys: int = 0
    sales: int = 0
    grabs: int = 0
    steals_completed: int = 0
    stolen_from: int = 0
    tags_made: int = 0
    times_tagged: int = 0
    locks_used: int = 0
    raids_blocked_by_lock: int = 0
    insurance_bought: int = 0
    insurance_premiums_paid: float = 0.0
    insurance_triggers: int = 0
    insurance_payouts: float = 0.0
    insured_bank_value_sum: float = 0.0


@dataclass(slots=True)
class PlayerRoundResult:
    base_idx: int
    archetype: str
    final_cash: float
    pedestal_bank_value: float
    carried_bank_value: float
    net_worth: float
    pedestal_count: int
    has_legendary: bool
    has_rainbow: bool
    has_mutated: bool
    buys: int
    sales: int
    grabs: int
    steals_completed: int
    stolen_from: int
    tags_made: int
    times_tagged: int
    locks_used: int
    locked_time_s: float
    insurance_bought: int
    insurance_premiums_paid: float
    insurance_triggers: int
    insurance_payouts: float
    insured_bank_value_sum: float


@dataclass(slots=True)
class RoundResult:
    seed: int
    num_players: int
    players: list[PlayerRoundResult]
    winner_idx: int
    # Conveyor
    spawns_total: int
    spawns_by_rarity: list[int]
    buys_by_rarity: list[int]
    expired_by_rarity: list[int]
    spawns_by_mutation: list[int]
    buys_by_mutation: list[int]
    # Steals & raids
    first_raid_time_s: float | None  # First grab in round
    first_steal_time_s: float | None  # First completed steal in round
    total_grabs: int
    total_steals: int
    total_tags: int
    total_stolen_bank_value: float
    raids_blocked_by_lock: int
    # Legendary tracking
    legendaries_spawned: int
    legendaries_bought: int
    legendaries_expired: int
    legendaries_stolen: int
    winner_has_legendary: bool
    # Trajectories sampled at 30s intervals (0, 30, 60, ..., 300)
    mean_net_worth_curve: list[float]
    mean_cash_curve: list[float]
    mean_pedestals_curve: list[float]
    cumulative_steals_curve: list[int]
    belt_mode: str = DEFAULT_BELT_MODE


def segment_min_distance(
    ax0: float,
    ay0: float,
    ax1: float,
    ay1: float,
    bx0: float,
    by0: float,
    bx1: float,
    by1: float,
) -> float:
    """Exact minimum Euclidean distance between two linearly moving points over t in [0, 1]."""
    rx0 = ax0 - bx0
    ry0 = ay0 - by0
    vx = (ax1 - ax0) - (bx1 - bx0)
    vy = (ay1 - ay0) - (by1 - by0)
    v2 = vx * vx + vy * vy
    if v2 <= 1e-12:
        return math.hypot(rx0, ry0)
    t = -(rx0 * vx + ry0 * vy) / v2
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return math.hypot(rx0 + t * vx, ry0 + t * vy)


def _weighted_choice(rng: random.Random, cum_weights: tuple[float, ...]) -> int:
    r = rng.random() * cum_weights[-1]
    idx = bisect.bisect_right(cum_weights, r)
    return idx if idx < len(cum_weights) else len(cum_weights) - 1


def _creature_round_score(c: Creature, remaining_s: float, horizon_s: float) -> float:
    eff_s = remaining_s if remaining_s < horizon_s else horizon_s
    return c.bank_value + c.income_per_sec * eff_s


def _move_toward_point(
    x: float, y: float, tx: float, ty: float, max_dist: float
) -> tuple[float, float, float]:
    dx = tx - x
    dy = ty - y
    d = math.hypot(dx, dy)
    if d <= max_dist or d <= 1e-9:
        return tx, ty, max_dist - d
    inv = max_dist / d
    return x + dx * inv, y + dy * inv, 0.0


def _step_player_with_walls(
    arena: ArenaMap,
    bases: list[BaseState],
    player: PlayerState,
    tx: float,
    ty: float,
    step_budget: float,
    t: float,
) -> tuple[float, float, bool]:
    """Move player up to step_budget px toward (tx, ty) via base door thresholds.

    Returns (new_x, new_y, blocked_by_lock).
    """
    x, y = player.x, player.y
    src_base = arena.base_containing_point(x, y)
    dst_base = arena.base_containing_point(tx, ty)

    if src_base == dst_base:
        nx, ny, _ = _move_toward_point(x, y, tx, ty, step_budget)
        return nx, ny, False

    rem = step_budget
    if src_base >= 0:
        b_src = arena.bases[src_base]
        dcx, dcy = b_src.door_center
        if (b_src.inward_normal_y < 0 and y < dcy) or (
            b_src.inward_normal_y > 0 and y > dcy
        ):
            x, y, rem = _move_toward_point(x, y, dcx, dcy, rem)
            if rem <= 1e-6:
                return x, y, False
        ox, oy = b_src.outer_threshold
        x, y, rem = _move_toward_point(x, y, ox, oy, rem)
        if rem <= 1e-6:
            return x, y, False

    if dst_base >= 0:
        b_dst = arena.bases[dst_base]
        ox, oy = b_dst.outer_threshold
        dcx, dcy = b_dst.door_center
        # Skip outer_threshold if already inside the doorway approach corridor between
        # outer_threshold and door_center (prevents backtracking oscillation at y=288..304 / 976..992)
        in_door_corridor = (
            b_dst.door_x1 <= x <= b_dst.door_x2
            and (
                (b_dst.inward_normal_y < 0 and dcy <= y <= oy)
                or (b_dst.inward_normal_y > 0 and oy <= y <= dcy)
            )
        )
        if not in_door_corridor:
            x, y, rem = _move_toward_point(x, y, ox, oy, rem)
            if rem <= 1e-6:
                return x, y, False
        if dst_base != player.idx and t < bases[dst_base].lock_until:
            return x, y, True
        x, y, rem = _move_toward_point(x, y, dcx, dcy, rem)
        if rem <= 1e-6:
            return x, y, False
        x, y, _ = _move_toward_point(x, y, tx, ty, rem)
        return x, y, False

    x, y, _ = _move_toward_point(x, y, tx, ty, rem)
    return x, y, False


def _intercept_belt_item(
    arena: ArenaMap,
    cfg: GameConfig,
    player_x: float,
    player_y: float,
    src_base: int,
    item: BeltItem,
    now_t: float,
    interact_range_px: float = INTERACT_RANGE_PX,
) -> tuple[bool, float, float, float]:
    """Check if player can reach moving belt item before expiry.

    Returns (reachable, travel_time_s, intercept_x, intercept_y).
    """
    time_left = item.expire_time - now_t
    if time_left <= 0.1:
        return False, 0.0, 0.0, 0.0

    ride_s = item.expire_time - item.spawn_time
    dx = item.end_x - item.start_x
    frac = (now_t - item.spawn_time) / ride_s
    ix = item.start_x + (0.0 if frac < 0.0 else (1.0 if frac > 1.0 else frac)) * dx
    iy = item.y
    t_est = 0.0
    inv_speed = 1.0 / cfg.base_speed_px_per_sec
    for _ in range(2):
        dist = arena.path_distance(player_x, player_y, ix, iy, src_base=src_base, dst_base=-1)
        eff_dist = dist - interact_range_px * 0.75
        t_est = eff_dist * inv_speed if eff_dist > 0.0 else 0.0
        if t_est >= time_left:
            return False, t_est, ix, iy
        est_frac = (now_t + t_est - item.spawn_time) / ride_s
        if est_frac > 1.0:
            return False, t_est, item.end_x, iy
        ix = item.start_x + est_frac * dx

    return True, t_est, ix, iy


def _estimate_raid_success(
    arena: ArenaMap,
    cfg: GameConfig,
    r_owner: PlayerState,
    r_idx: int,
    ped_x: float,
    ped_y: float,
    my_door_x: float,
    my_door_y: float,
    approach_t: float,
    carry_t: float,
    t: float,
) -> float:
    """Estimate escape probability given rival owner's current state and arena geometry."""
    if r_owner.carrying is not None:
        # Owner is carrying at reduced speed; unlikely to abandon delivery unless very close
        return 0.80
    if t < r_owner.stunned_until:
        return 0.85

    # Compare owner's intercept time to thief's home door (worst-case chase endpoint)
    # vs thief's carry time. If owner is inside own base and free, escape is near-impossible.
    owner_to_ped = arena.path_distance(r_owner.x, r_owner.y, ped_x, ped_y)
    if owner_to_ped < 200.0 and approach_t < 2.5:
        return 0.05

    owner_to_thief_door = arena.path_distance(r_owner.x, r_owner.y, my_door_x, my_door_y)
    # Owner learns of grab when thief arrives at pedestal (after approach_t) + reaction delay
    owner_chase_t = (
        max(0.0, owner_to_thief_door - cfg.tag_range_px) / cfg.base_speed_px_per_sec
        + r_owner.archetype.reaction_delay_s
    )
    # Also consider owner heading back toward their own base during approach_t
    effective_owner_t = min(
        owner_chase_t,
        (max(0.0, owner_to_ped - cfg.tag_range_px) / cfg.base_speed_px_per_sec)
        + r_owner.archetype.reaction_delay_s
        + 0.4,
    )
    margin = effective_owner_t - carry_t
    if margin >= 1.5:
        return 0.85
    if margin >= 0.0:
        return 0.62
    if margin >= -1.2:
        return 0.36
    if margin >= -2.5:
        return 0.18
    return 0.05


def simulate_round(
    cfg: GameConfig,
    arena: ArenaMap,
    seed: int,
    num_players: int | None = None,
    dt: float = DEFAULT_DT_S,
    archetypes: tuple[Archetype, ...] | None = None,
    belt_mode: str = DEFAULT_BELT_MODE,
    interact_range_px: float = INTERACT_RANGE_PX,
    idle_seats: frozenset[int] = frozenset(),
) -> RoundResult:
    """Run one complete deterministic round and return detailed telemetry.

    Players in `idle_seats` never act: they stand on their spawn with the starting cash.
    """
    if belt_mode not in BELT_MODES:
        raise ValueError(f"Unknown belt_mode {belt_mode!r}; expected one of {BELT_MODES}")
    rng = random.Random(seed)
    n_players = cfg.max_players if num_players is None else num_players
    if n_players < 1 or n_players > cfg.base_slot_count:
        raise ValueError(f"num_players {n_players} out of range 1..{cfg.base_slot_count}")

    if any(seat < 0 or seat >= n_players for seat in idle_seats):
        raise ValueError(f"idle_seats {sorted(idle_seats)} out of range 0..{n_players - 1}")

    pool = list(ARCHETYPES if archetypes is None else archetypes)
    while len(pool) < n_players:
        pool.extend(ARCHETYPES)
    rng.shuffle(pool)
    assigned = pool[:n_players]

    players: list[PlayerState] = []
    bases: list[BaseState] = []
    for i in range(n_players):
        bgeo = arena.bases[i]
        sx, sy = bgeo.spawn
        players.append(
            PlayerState(
                idx=i,
                archetype=assigned[i],
                x=sx,
                y=sy,
                x0=sx,
                y0=sy,
                cash=cfg.starting_cash,
                target_x=sx,
                target_y=sy,
                raid_cooldown_until=[0.0] * n_players,
            )
        )
        bases.append(
            BaseState(
                base_idx=i,
                pedestals=[None] * cfg.pedestals_per_base,
                insured_until=[0.0] * cfg.pedestals_per_base,
            )
        )

    belt: list[BeltItem] = []
    next_cid = 1
    next_spawn_t = 0.0
    next_income_t = cfg.income_settle_interval_s

    n_rarities = len(cfg.rarities)
    n_mutations = len(cfg.mutations)
    legendary_id = next((r.id for r in cfg.rarities if r.key == "legendary"), n_rarities - 1)
    rainbow_id = next((m.id for m in cfg.mutations if m.key == "rainbow"), n_mutations - 1)

    spawns_total = 0
    spawns_by_rarity = [0] * n_rarities
    buys_by_rarity = [0] * n_rarities
    expired_by_rarity = [0] * n_rarities
    spawns_by_mutation = [0] * n_mutations
    buys_by_mutation = [0] * n_mutations

    first_raid_time_s: float | None = None
    first_steal_time_s: float | None = None
    total_grabs = 0
    total_steals = 0
    total_tags = 0
    total_stolen_bank_value = 0.0
    legendaries_stolen = 0

    sample_interval = 30.0
    next_sample_t = 0.0
    mean_nw_curve: list[float] = []
    mean_cash_curve: list[float] = []
    mean_peds_curve: list[float] = []
    cum_steals_curve: list[int] = []

    def _record_sample() -> None:
        nw_sum = 0.0
        cash_sum = 0.0
        ped_sum = 0
        for p in players:
            b = bases[p.idx]
            pbv = b.total_bank_value()
            cbv = (
                p.carrying.creature.bank_value
                if (
                    p.carrying is not None
                    and p.carrying.kind == "bought"
                    and cfg.net_worth_includes_carried
                )
                else 0.0
            )
            nw_sum += p.cash + pbv + cbv
            cash_sum += p.cash
            ped_sum += b.occupied_count()
        mean_nw_curve.append(nw_sum / n_players)
        mean_cash_curve.append(cash_sum / n_players)
        mean_peds_curve.append(ped_sum / n_players)
        cum_steals_curve.append(total_steals)

    total_steps = int(round(cfg.round_duration_s / dt))
    player_order = list(range(n_players))
    base_speed = cfg.base_speed_px_per_sec
    carry_speed = cfg.carrying_speed_px_per_sec
    inv_base_speed = 1.0 / base_speed
    inv_carry_speed = 1.0 / carry_speed
    ride_s = belt_ride_s(cfg, belt_mode)
    belt_geom = arena.belt
    arena_bases = arena.bases

    for step in range(total_steps):
        t = step * dt
        remaining_s = cfg.round_duration_s - t

        if t + 1e-9 >= next_sample_t:
            _record_sample()
            next_sample_t += sample_interval

        # 1a. Expire belt items whose ride ended
        if belt:
            kept: list[BeltItem] = []
            for item in belt:
                if t + 1e-9 >= item.expire_time:
                    expired_by_rarity[item.creature.rarity_id] += 1
                else:
                    kept.append(item)
            belt = kept

        # 1b. Spawn conveyor item on schedule
        if t + 1e-9 >= next_spawn_t:
            if len(belt) < cfg.max_visible_items:
                sp_id = _weighted_choice(rng, cfg.species_cum_weights)
                ra_id = _weighted_choice(rng, cfg.rarity_cum_weights)
                mu_id = _weighted_choice(rng, cfg.mutation_cum_weights)
                c = Creature(
                    cid=next_cid,
                    species_id=sp_id,
                    rarity_id=ra_id,
                    mutation_id=mu_id,
                    price=cfg.calc_price(sp_id, ra_id, mu_id),
                    income_per_sec=cfg.calc_income_per_sec(sp_id, ra_id, mu_id),
                    bank_value=cfg.calc_bank_value(sp_id, ra_id, mu_id),
                )
                next_cid += 1
                start_x, end_x = belt_item_endpoints(belt_geom, belt_mode, spawns_total)
                belt.append(
                    BeltItem(
                        creature=c,
                        spawn_time=t,
                        expire_time=t + ride_s,
                        start_x=start_x,
                        end_x=end_x,
                        y=belt_geom.start_y,
                    )
                )
                spawns_total += 1
                spawns_by_rarity[ra_id] += 1
                spawns_by_mutation[mu_id] += 1
            next_spawn_t += cfg.spawn_interval_s

        # 1c. Income settlement on crank interval
        if t > 0.0 and t + 1e-9 >= next_income_t:
            for p in players:
                inc = bases[p.idx].total_income_per_sec()
                if cfg.carried_earns_income and p.carrying is not None:
                    inc += p.carrying.creature.income_per_sec
                p.cash += inc * cfg.income_settle_interval_s
            next_income_t += cfg.income_settle_interval_s

        # Track lock uptime
        for b in bases:
            if t < b.lock_until:
                b.locked_time_s += dt

        rng.shuffle(player_order)

        active_thief_of = [-1] * n_players
        for p in players:
            if p.carrying is not None and p.carrying.kind == "stolen":
                active_thief_of[p.carrying.from_base] = p.idx

        # 2. Decision & Remote Door Lock phase
        for pid in player_order:
            p = players[pid]
            my_base = bases[pid]
            my_geo = arena_bases[pid]
            arch = p.archetype

            if pid in idle_seats or t < p.stunned_until:
                continue

            # 2a. Door lock decision (remote activation allowed anywhere)
            if t >= my_base.lock_ready_at and my_base.occupied_count() > 0:
                can_lock = cfg.lock_remote_activation or arena.is_inside_base_interior(
                    pid, p.x, p.y
                )
                if can_lock:
                    my_bv = my_base.total_bank_value()
                    door_cx, door_cy = my_geo.door_center
                    threat_near = False
                    threat_r = arch.lock_threat_radius_px
                    for other in players:
                        if other.idx == pid or other.carrying is not None:
                            continue
                        if math.hypot(other.x - door_cx, other.y - door_cy) <= threat_r:
                            threat_near = True
                            break
                    away_from_base = not arena.is_inside_base_interior(pid, p.x, p.y)
                    if (threat_near and my_bv >= 25.0) or (
                        away_from_base and my_bv >= arch.lock_min_bank_value and remaining_s > 20.0
                    ):
                        my_base.lock_until = t + cfg.lock_duration_s
                        my_base.lock_ready_at = my_base.lock_until + cfg.lock_recharge_s
                        p.locks_used += 1
                        if cfg.lock_expels_intruders:
                            ox, oy = my_geo.outer_threshold
                            for other in players:
                                if other.idx != pid and arena.is_inside_base_interior(
                                    pid, other.x, other.y
                                ):
                                    other.x, other.y = ox, oy

            # 2b. Carrying a creature -> deliver home (or sell weakest at kiosk if full)
            if p.carrying is not None:
                free_slot = my_base.first_free_pedestal()
                if free_slot is not None:
                    p.intent = "escape" if p.carrying.kind == "stolen" else "deliver"
                    p.target_x, p.target_y = my_geo.inner_threshold
                else:
                    w_idx, w_val = my_base.weakest_pedestal(remaining_s)
                    c_val = _creature_round_score(
                        p.carrying.creature, remaining_s, arch.value_horizon_s
                    )
                    if w_idx >= 0 and c_val > w_val:
                        p.intent = "kiosk_sell"
                        p.target_pedestal = w_idx
                        p.target_x, p.target_y = my_geo.kiosk
                    else:
                        if p.carrying.kind == "stolen":
                            orig_b = bases[p.carrying.from_base]
                            fp = p.carrying.from_pedestal
                            if orig_b.pedestals[fp] is None:
                                orig_b.pedestals[fp] = p.carrying.creature
                            else:
                                alt = orig_b.first_free_pedestal()
                                if alt is not None:
                                    orig_b.pedestals[alt] = p.carrying.creature
                        elif len(belt) < cfg.max_visible_items:
                            start_x, end_x = belt_item_endpoints(belt_geom, belt_mode, spawns_total)
                            belt.append(
                                BeltItem(
                                    creature=p.carrying.creature,
                                    spawn_time=t,
                                    expire_time=t + ride_s,
                                    start_x=start_x,
                                    end_x=end_x,
                                    y=belt_geom.start_y,
                                )
                            )
                        p.carrying = None
                        p.intent = "idle"
                continue

            # 2c. Defend against an active thief carrying one of our creatures
            thief_idx = active_thief_of[pid]
            if thief_idx >= 0 and t >= p.alert_react_at:
                thief = players[thief_idx]
                thief_geo = arena_bases[thief_idx]
                thief_to_home = arena.path_distance(
                    thief.x, thief.y, thief_geo.door_center[0], thief_geo.door_center[1]
                )
                me_to_thief = arena.path_distance(p.x, p.y, thief.x, thief.y)
                thief_time = thief_to_home * inv_carry_speed
                catch_time = max(0.0, me_to_thief - cfg.tag_range_px) * inv_base_speed
                if catch_time <= thief_time + 1.2:
                    p.intent = "defend"
                    p.target_base = thief_idx
                    p.target_x, p.target_y = thief.x, thief.y
                    continue

            # 2d. Opportunistic insurance at own kiosk when inside/near own base
            if (
                remaining_s > 25.0
                and p.cash >= cfg.insurance_cost + arch.insure_cash_buffer
                and my_base.occupied_count() > 0
                and (
                    arena.is_inside_base_interior(pid, p.x, p.y)
                    or math.hypot(p.x - my_geo.door_center[0], p.y - my_geo.door_center[1]) < 160.0
                )
            ):
                best_ins_idx = -1
                best_ins_bv = 0.0
                min_bv = cfg.insurance_cost * arch.insure_ratio
                for pi, c in enumerate(my_base.pedestals):
                    if c is not None and t >= my_base.insured_until[pi] and c.bank_value >= min_bv:
                        if c.bank_value > best_ins_bv:
                            best_ins_bv = c.bank_value
                            best_ins_idx = pi
                if best_ins_idx >= 0:
                    p.intent = "kiosk_insure"
                    p.target_pedestal = best_ins_idx
                    p.target_x, p.target_y = my_geo.kiosk
                    continue

            # 2e. Keep pursuing valid committed target between rethinks
            if t < p.rethink_at and p.intent in ("shop", "raid"):
                if p.intent == "shop":
                    item = next((it for it in belt if it.creature.cid == p.target_belt_cid), None)
                    if item is not None and p.cash >= item.creature.price:
                        ok, _, ix, iy = _intercept_belt_item(
                            arena, cfg, p.x, p.y, arena.base_containing_point(p.x, p.y), item, t,
                            interact_range_px,
                        )
                        if ok:
                            p.target_x, p.target_y = ix, iy
                            continue
                elif p.intent == "raid":
                    tb = p.target_base
                    tp = p.target_pedestal
                    if (
                        0 <= tb < n_players
                        and t >= bases[tb].lock_until
                        and t >= p.raid_cooldown_until[tb]
                        and bases[tb].pedestals[tp] is not None
                    ):
                        # Abort raid if owner rushed home and is right on top of the pedestal
                        r_owner = players[tb]
                        px, py = arena_bases[tb].pedestals[tp]
                        if (
                            r_owner.carrying is None
                            and t >= r_owner.stunned_until
                            and math.hypot(r_owner.x - px, r_owner.y - py) < 150.0
                            and math.hypot(p.x - px, p.y - py) > 60.0
                        ):
                            p.intent = "idle"
                        else:
                            continue

            # 2f. Full utility evaluation: Shop vs Raid vs Patrol
            p.rethink_at = t + 0.75
            src_base = arena.base_containing_point(p.x, p.y)
            has_free_slot = my_base.first_free_pedestal() is not None
            weak_idx, weak_score = (
                (-1, 0.0) if has_free_slot else my_base.weakest_pedestal(remaining_s)
            )
            my_income_s = my_base.total_income_per_sec()
            my_occ = my_base.occupied_count()

            best_action = "idle"
            best_score = 0.0
            best_tx, best_ty = p.x, p.y
            best_belt_cid = -1
            best_raid_base = -1
            best_raid_ped = -1

            # Evaluate belt items
            for item in belt:
                c = item.creature
                ok, travel_t, ix, iy = _intercept_belt_item(
                    arena, cfg, p.x, p.y, src_base, item, t, interact_range_px
                )
                if not ok:
                    continue
                if p.cash + my_income_s * travel_t < c.price:
                    continue
                carry_dist = arena.path_distance(
                    ix, iy, my_geo.door_center[0], my_geo.door_center[1], src_base=-1, dst_base=pid
                )
                carry_t = carry_dist * inv_carry_speed
                if travel_t + carry_t + 1.0 >= remaining_s:
                    continue

                raw_val = _creature_round_score(
                    c, remaining_s - travel_t - carry_t, arch.value_horizon_s
                )
                if not has_free_slot:
                    net_val = raw_val - weak_score - c.price
                    extra_t = 1.5
                else:
                    net_val = raw_val - c.price
                    extra_t = 0.0

                if net_val <= 0.0:
                    continue

                if (
                    c.rarity_id == 0
                    and c.mutation_id == 0
                    and my_occ >= 3
                    and c.price < p.cash * 0.25 * arch.save_bias
                ):
                    net_val *= 0.65

                hype = (
                    arch.legendary_hype
                    if c.rarity_id == legendary_id
                    else (1.3 if c.mutation_id > 0 else 1.0)
                )
                score = (net_val * hype) / (travel_t + carry_t + extra_t + 2.0)
                if score > best_score:
                    best_score = score
                    best_action = "shop"
                    best_tx, best_ty = ix, iy
                    best_belt_cid = c.cid

            # Evaluate rival bases to raid
            my_door_x, my_door_y = my_geo.door_center
            for r_idx in range(n_players):
                if r_idx == pid:
                    continue
                if t < p.raid_cooldown_until[r_idx]:
                    continue
                r_base = bases[r_idx]
                if t < r_base.lock_until:
                    continue
                if r_base.occupied_count() == 0:
                    continue

                r_geo = arena_bases[r_idx]
                r_owner = players[r_idx]
                top_p = -1
                top_val = 0.0
                for pi, c in enumerate(r_base.pedestals):
                    if c is None:
                        continue
                    v = _creature_round_score(c, remaining_s, arch.value_horizon_s)
                    if c.rarity_id == legendary_id:
                        v *= arch.legendary_hype
                    elif c.mutation_id > 0:
                        v *= 1.25
                    if v > top_val:
                        top_val = v
                        top_p = pi
                if top_p < 0:
                    continue

                px, py = r_geo.pedestals[top_p]
                approach_dist = arena.path_distance(
                    p.x, p.y, px, py, src_base=src_base, dst_base=r_idx
                )
                approach_t = approach_dist * inv_base_speed
                carry_dist = arena.path_distance(
                    px, py, my_door_x, my_door_y, src_base=r_idx, dst_base=pid
                )
                carry_t = carry_dist * inv_carry_speed

                if approach_t + carry_t + 1.5 >= remaining_s:
                    continue

                est_success = _estimate_raid_success(
                    arena,
                    cfg,
                    r_owner,
                    r_idx,
                    px,
                    py,
                    my_door_x,
                    my_door_y,
                    approach_t,
                    carry_t,
                    t,
                )
                if t >= r_base.lock_ready_at:
                    est_success *= 0.80

                if est_success < arch.raid_risk_tolerance:
                    continue

                net_gain = top_val if has_free_slot else (top_val - weak_score)
                if net_gain <= 8.0:
                    continue

                # Stealing both gains value and denies rival; penalize failed-raid time cost
                fail_penalty = (1.0 - est_success) * (approach_t + cfg.tag_stun_duration_s) * 2.0
                score = (est_success * net_gain * arch.raid_affinity) / (
                    approach_t + carry_t + fail_penalty + 2.5
                )
                if score > best_score:
                    best_score = score
                    best_action = "raid"
                    best_tx, best_ty = px, py
                    best_raid_base = r_idx
                    best_raid_ped = top_p

            if best_action == "shop":
                p.intent = "shop"
                p.target_x, p.target_y = best_tx, best_ty
                p.target_belt_cid = best_belt_cid
            elif best_action == "raid":
                p.intent = "raid"
                p.target_x, p.target_y = best_tx, best_ty
                p.target_base = best_raid_base
                p.target_pedestal = best_raid_ped
            else:
                p.intent = "idle"
                ox, oy = my_geo.outer_threshold
                clamped_ox = min(max(ox, belt_geom.start_x + 80.0), belt_geom.end_x - 80.0)
                if belt_mode == "ltr":
                    # Smart players gravitate toward the spawn-side / left-center of the belt
                    # rather than passively waiting at the far expiry end.
                    spawn_camp_x = belt_geom.start_x + 140.0 + (1.0 - arch.patrol_belt_bias) * 260.0
                    belt_x = 0.65 * spawn_camp_x + 0.35 * clamped_ox
                elif belt_mode == "alternating":
                    # Symmetric spawns from both ends: patrol own belt side blended with center.
                    mid_x = 0.5 * (belt_geom.start_x + belt_geom.end_x)
                    belt_x = 0.35 * mid_x + 0.65 * clamped_ox
                else:
                    # Center spawns: gravitate toward the central belt spawn point.
                    mid_x = 0.5 * (belt_geom.start_x + belt_geom.end_x)
                    belt_x = 0.65 * mid_x + 0.35 * clamped_ox
                belt_y = belt_geom.start_y + (56.0 if my_geo.side == "bottom" else -56.0)
                w = arch.patrol_belt_bias
                p.target_x = ox * (1.0 - w) + belt_x * w
                p.target_y = oy * (1.0 - w) + belt_y * w

        # 3. Movement phase
        for p in players:
            p.x0 = p.x
            p.y0 = p.y
            if t < p.stunned_until:
                continue
            speed = carry_speed if p.carrying is not None else base_speed
            nx, ny, blocked = _step_player_with_walls(
                arena, bases, p, p.target_x, p.target_y, speed * dt, t
            )
            p.x, p.y = nx, ny
            if blocked:
                p.raids_blocked_by_lock += 1
                p.intent = "idle"
                p.rethink_at = t

        # 4a. Tagging resolution (continuous closest-approach within tag_range_px)
        for pid in player_order:
            thief = players[pid]
            if thief.carrying is None or thief.carrying.kind != "stolen":
                continue
            orig_owner_idx = thief.carrying.from_base
            owner = players[orig_owner_idx]
            if (
                orig_owner_idx in idle_seats
                or t < owner.stunned_until
                or t < owner.alert_react_at
            ):
                continue
            if cfg.only_original_owner_can_tag:
                d_min = segment_min_distance(
                    owner.x0,
                    owner.y0,
                    owner.x,
                    owner.y,
                    thief.x0,
                    thief.y0,
                    thief.x,
                    thief.y,
                )
                if d_min <= cfg.tag_range_px:
                    orig_base = bases[orig_owner_idx]
                    fp = thief.carrying.from_pedestal
                    if orig_base.pedestals[fp] is None:
                        orig_base.pedestals[fp] = thief.carrying.creature
                    else:
                        alt = orig_base.first_free_pedestal()
                        if alt is not None:
                            orig_base.pedestals[alt] = thief.carrying.creature
                    thief.carrying = None
                    thief.stunned_until = t + cfg.tag_stun_duration_s
                    thief.raid_cooldown_until[orig_owner_idx] = t + 10.0
                    thief.intent = "idle"
                    thief.rethink_at = thief.stunned_until
                    thief.times_tagged += 1
                    owner.tags_made += 1
                    total_tags += 1

        # 4b. Deposit resolution (inward door line crossing or inside base with free pedestal)
        for pid in player_order:
            p = players[pid]
            if p.carrying is None or t < p.stunned_until:
                continue
            crossed = arena.crossed_door_inward(pid, p.x0, p.y0, p.x, p.y)
            inside = arena.is_inside_base_interior(pid, p.x, p.y)
            if crossed or inside:
                my_base = bases[pid]
                slot = my_base.first_free_pedestal()
                if slot is not None:
                    carried = p.carrying
                    c = carried.creature
                    my_base.pedestals[slot] = c
                    if carried.kind == "stolen":
                        c.steal_count += 1
                        p.steals_completed += 1
                        victim = players[carried.from_base]
                        victim.stolen_from += 1
                        total_steals += 1
                        total_stolen_bank_value += c.bank_value
                        if first_steal_time_s is None:
                            first_steal_time_s = t
                        if c.rarity_id == legendary_id:
                            legendaries_stolen += 1
                        v_base = bases[carried.from_base]
                        fp = carried.from_pedestal
                        if t < v_base.insured_until[fp]:
                            payout = c.bank_value * cfg.insurance_payout_bank_value_rate
                            victim.cash += payout
                            victim.insurance_triggers += 1
                            victim.insurance_payouts += payout
                            v_base.insured_until[fp] = 0.0
                    p.carrying = None
                    p.intent = "idle"
                    p.rethink_at = t

        # 4c. Buy / Grab / Kiosk actions
        for pid in player_order:
            p = players[pid]
            if t < p.stunned_until:
                continue

            if p.intent == "shop" and p.carrying is None:
                found_idx = -1
                for bi, item in enumerate(belt):
                    if item.creature.cid == p.target_belt_cid:
                        found_idx = bi
                        break
                if found_idx >= 0:
                    item = belt[found_idx]
                    frac = (t - item.spawn_time) / ride_s
                    bx, by = item.position_at_fraction(frac)
                    if (
                        math.hypot(p.x - bx, p.y - by) <= interact_range_px
                        and p.cash >= item.creature.price
                    ):
                        p.cash -= item.creature.price
                        c = item.creature
                        c.original_buyer = pid
                        belt.pop(found_idx)
                        p.carrying = CarriedState(
                            creature=c,
                            kind="bought",
                            from_base=-1,
                            from_pedestal=-1,
                            grab_time=t,
                        )
                        p.buys += 1
                        buys_by_rarity[c.rarity_id] += 1
                        buys_by_mutation[c.mutation_id] += 1
                        p.intent = "deliver"

            elif p.intent == "raid" and p.carrying is None:
                tb = p.target_base
                tp = p.target_pedestal
                if 0 <= tb < n_players and tb != pid:
                    t_base = bases[tb]
                    c = t_base.pedestals[tp]
                    if c is not None and arena.is_inside_base_interior(tb, p.x, p.y):
                        px, py = arena_bases[tb].pedestals[tp]
                        if math.hypot(p.x - px, p.y - py) <= interact_range_px:
                            t_base.pedestals[tp] = None
                            p.carrying = CarriedState(
                                creature=c,
                                kind="stolen",
                                from_base=tb,
                                from_pedestal=tp,
                                grab_time=t,
                            )
                            p.grabs += 1
                            total_grabs += 1
                            if first_raid_time_s is None:
                                first_raid_time_s = t
                            victim = players[tb]
                            victim.alert_react_at = t + victim.archetype.reaction_delay_s
                            p.intent = "escape"

            elif p.intent == "kiosk_sell":
                kx, ky = arena_bases[pid].kiosk
                if math.hypot(p.x - kx, p.y - ky) <= interact_range_px:
                    tp = p.target_pedestal
                    my_base = bases[pid]
                    if 0 <= tp < cfg.pedestals_per_base and my_base.pedestals[tp] is not None:
                        sold = my_base.pedestals[tp]
                        assert sold is not None
                        p.cash += sold.bank_value
                        my_base.pedestals[tp] = None
                        my_base.insured_until[tp] = 0.0
                        p.sales += 1
                        if p.carrying is not None:
                            carried = p.carrying
                            my_base.pedestals[tp] = carried.creature
                            if carried.kind == "stolen":
                                carried.creature.steal_count += 1
                                p.steals_completed += 1
                                victim = players[carried.from_base]
                                victim.stolen_from += 1
                                total_steals += 1
                                total_stolen_bank_value += carried.creature.bank_value
                                if first_steal_time_s is None:
                                    first_steal_time_s = t
                                if carried.creature.rarity_id == legendary_id:
                                    legendaries_stolen += 1
                                v_base = bases[carried.from_base]
                                fp = carried.from_pedestal
                                if t < v_base.insured_until[fp]:
                                    payout = (
                                        carried.creature.bank_value
                                        * cfg.insurance_payout_bank_value_rate
                                    )
                                    victim.cash += payout
                                    victim.insurance_triggers += 1
                                    victim.insurance_payouts += payout
                                    v_base.insured_until[fp] = 0.0
                            p.carrying = None
                    p.intent = "idle"
                    p.rethink_at = t

            elif p.intent == "kiosk_insure" and p.carrying is None:
                kx, ky = arena_bases[pid].kiosk
                if math.hypot(p.x - kx, p.y - ky) <= interact_range_px:
                    tp = p.target_pedestal
                    my_base = bases[pid]
                    if (
                        0 <= tp < cfg.pedestals_per_base
                        and my_base.pedestals[tp] is not None
                        and t >= my_base.insured_until[tp]
                        and p.cash >= cfg.insurance_cost
                    ):
                        c = my_base.pedestals[tp]
                        assert c is not None
                        p.cash -= cfg.insurance_cost
                        my_base.insured_until[tp] = t + cfg.insurance_duration_s
                        p.insurance_bought += 1
                        p.insurance_premiums_paid += cfg.insurance_cost
                        p.insured_bank_value_sum += c.bank_value
                    p.intent = "idle"
                    p.rethink_at = t

    # Final income tick at t == round_duration_s
    if cfg.round_duration_s + 1e-9 >= next_income_t:
        for p in players:
            inc = bases[p.idx].total_income_per_sec()
            if cfg.carried_earns_income and p.carrying is not None:
                inc += p.carrying.creature.income_per_sec
            p.cash += inc * cfg.income_settle_interval_s

    # 5. End of round: return carried creatures to their owners
    for p in players:
        if p.carrying is None:
            continue
        if p.carrying.kind == "stolen":
            orig_base = bases[p.carrying.from_base]
            fp = p.carrying.from_pedestal
            if orig_base.pedestals[fp] is None:
                orig_base.pedestals[fp] = p.carrying.creature
            else:
                alt = orig_base.first_free_pedestal()
                if alt is not None:
                    orig_base.pedestals[alt] = p.carrying.creature
            p.carrying = None
        else:
            my_base = bases[p.idx]
            slot = my_base.first_free_pedestal()
            if slot is not None:
                my_base.pedestals[slot] = p.carrying.creature
                p.carrying = None

    _record_sample()

    player_results: list[PlayerRoundResult] = []
    winner_idx = 0
    best_nw = -1.0
    for p in players:
        b = bases[p.idx]
        ped_bv = b.total_bank_value()
        car_bv = (
            p.carrying.creature.bank_value
            if (p.carrying is not None and cfg.net_worth_includes_carried)
            else 0.0
        )
        nw = p.cash + ped_bv + car_bv
        all_owned = [c for c in b.pedestals if c is not None]
        if p.carrying is not None and cfg.net_worth_includes_carried:
            all_owned.append(p.carrying.creature)
        has_leg = any(c.rarity_id == legendary_id for c in all_owned)
        has_rb = any(c.mutation_id == rainbow_id for c in all_owned)
        has_mut = any(c.mutation_id > 0 for c in all_owned)

        pr = PlayerRoundResult(
            base_idx=p.idx,
            archetype="idle" if p.idx in idle_seats else p.archetype.name,
            final_cash=p.cash,
            pedestal_bank_value=ped_bv,
            carried_bank_value=car_bv,
            net_worth=nw,
            pedestal_count=b.occupied_count(),
            has_legendary=has_leg,
            has_rainbow=has_rb,
            has_mutated=has_mut,
            buys=p.buys,
            sales=p.sales,
            grabs=p.grabs,
            steals_completed=p.steals_completed,
            stolen_from=p.stolen_from,
            tags_made=p.tags_made,
            times_tagged=p.times_tagged,
            locks_used=p.locks_used,
            locked_time_s=b.locked_time_s,
            insurance_bought=p.insurance_bought,
            insurance_premiums_paid=p.insurance_premiums_paid,
            insurance_triggers=p.insurance_triggers,
            insurance_payouts=p.insurance_payouts,
            insured_bank_value_sum=p.insured_bank_value_sum,
        )
        player_results.append(pr)
        if nw > best_nw:
            best_nw = nw
            winner_idx = p.idx

    return RoundResult(
        seed=seed,
        num_players=n_players,
        players=player_results,
        winner_idx=winner_idx,
        spawns_total=spawns_total,
        spawns_by_rarity=spawns_by_rarity,
        buys_by_rarity=buys_by_rarity,
        expired_by_rarity=expired_by_rarity,
        spawns_by_mutation=spawns_by_mutation,
        buys_by_mutation=buys_by_mutation,
        first_raid_time_s=first_raid_time_s,
        first_steal_time_s=first_steal_time_s,
        total_grabs=total_grabs,
        total_steals=total_steals,
        total_tags=total_tags,
        total_stolen_bank_value=total_stolen_bank_value,
        raids_blocked_by_lock=sum(p.raids_blocked_by_lock for p in players),
        legendaries_spawned=spawns_by_rarity[legendary_id],
        legendaries_bought=buys_by_rarity[legendary_id],
        legendaries_expired=expired_by_rarity[legendary_id],
        legendaries_stolen=legendaries_stolen,
        winner_has_legendary=player_results[winner_idx].has_legendary,
        mean_net_worth_curve=mean_nw_curve,
        mean_cash_curve=mean_cash_curve,
        mean_pedestals_curve=mean_peds_curve,
        cumulative_steals_curve=cum_steals_curve,
        belt_mode=belt_mode,
    )
