"""Unit tests for Snatchers economy simulator rules and contract loading.

Run with:
    sim/.venv/bin/python -m unittest discover -s sim -p "test_*.py" -v
"""

from __future__ import annotations

import copy
import json
import unittest
from pathlib import Path

from sim.balance_pass import CORNERS_EMPTY_SEATS, describe, live_groups
from sim.config import (
    DEFAULT_ARENA_PATH,
    DEFAULT_CONFIG_PATH,
    DEFAULT_SCHEMA_PATH,
    load_arena_map,
    load_game_config,
    validate_config_against_schema,
)
from sim.engine import (
    ARCHETYPES,
    BELT_MODES,
    BaseState,
    BeltItem,
    Creature,
    PlayerState,
    _intercept_belt_item,
    _step_player_with_walls,
    belt_item_endpoints,
    belt_ride_s,
    segment_min_distance,
    simulate_round,
)
from sim.run import run_batch

PROPOSED_CONFIG_PATH = Path(__file__).resolve().parent / "proposed-game-config.json"


class TestContractAndMap(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = load_game_config(DEFAULT_CONFIG_PATH, DEFAULT_SCHEMA_PATH, validate=True)
        self.arena = load_arena_map(DEFAULT_ARENA_PATH)

    def test_baseline_config_validates_against_schema_and_semantics(self) -> None:
        raw = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
        errors = validate_config_against_schema(raw, DEFAULT_SCHEMA_PATH)
        self.assertEqual(errors, [])

    def test_proposed_config_validates_if_present(self) -> None:
        if not PROPOSED_CONFIG_PATH.exists():
            self.skipTest("sim/proposed-game-config.json not generated yet")
        raw = json.loads(PROPOSED_CONFIG_PATH.read_text(encoding="utf-8"))
        errors = validate_config_against_schema(raw, DEFAULT_SCHEMA_PATH)
        self.assertEqual(errors, [], f"Proposed config schema/semantic errors: {errors}")

    def test_invalid_config_rejected(self) -> None:
        raw = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
        broken = copy.deepcopy(raw)
        broken["rarities"][0]["chancePct"] = 99  # Sum != 100
        errors = validate_config_against_schema(broken, DEFAULT_SCHEMA_PATH)
        self.assertTrue(any("sum to 100" in e for e in errors))

        broken2 = copy.deepcopy(raw)
        broken2["movement"]["carryingSpeedPxPerSec"] = (
            raw["movement"]["carryingSpeedPxPerSec"] + 10
        )
        errors2 = validate_config_against_schema(broken2, DEFAULT_SCHEMA_PATH)
        self.assertTrue(any("carryingSpeedPxPerSec" in e for e in errors2))

    def test_arena_wall_bitmap_and_door_line_rules(self) -> None:
        # Outer border tile (0, 0) is a wall; plaza center (30, 20) is walkable
        self.assertTrue(self.arena.is_wall_tile(0, 0))
        self.assertFalse(self.arena.is_wall_tile(30, 20))
        self.assertEqual(len(self.arena.bases), 6)
        self.assertEqual(self.arena.belt.length_px, 1120.0)

        # Top base 0 door line is y=272, x in [352, 416], inward is y > 272 -> y <= 272
        self.assertTrue(self.arena.crossed_door_inward(0, 384, 290, 384, 260))
        self.assertFalse(self.arena.crossed_door_inward(0, 384, 260, 384, 290))  # Outward
        self.assertFalse(self.arena.crossed_door_inward(0, 200, 290, 200, 260))  # Outside x range

        # Bottom base 3 door line is y=1008, x in [352, 416], inward is y < 1008 -> y >= 1008
        self.assertTrue(self.arena.crossed_door_inward(3, 384, 990, 384, 1020))
        self.assertFalse(self.arena.crossed_door_inward(3, 384, 1020, 384, 990))  # Outward

    def test_economy_formulas_match_game_design(self) -> None:
        # Pebblehog (0): basePrice=20, baseIncome=0.6
        # Legendary (3): priceMult=8, incomeMult=7
        # Rainbow (3): incomeMult=5, mutationAffectsBuyPrice=False
        # bankValueRatePct=70
        self.assertAlmostEqual(self.cfg.calc_price(0, 0, 0), 20.0, places=6)
        self.assertAlmostEqual(
            self.cfg.calc_price(0, 3, 3), 160.0, places=6
        )  # Mutation does not raise price
        self.assertAlmostEqual(
            self.cfg.calc_income_per_sec(0, 3, 3), 21.0, places=6
        )  # 0.6 * 7 * 5
        # Bank value = 70% * 20 * 8 * 5 = 560
        self.assertAlmostEqual(self.cfg.calc_bank_value(0, 3, 3), 560.0, places=6)

        # Quackazoid (11): basePrice=600, baseIncome=16.8, Rare (1, 2x/2x), Gold (1, 2x)
        self.assertAlmostEqual(self.cfg.calc_price(11, 1, 1), 1200.0, places=6)
        self.assertAlmostEqual(self.cfg.calc_income_per_sec(11, 1, 1), 67.2, places=6)
        # Bank value = 70% * 600 * 2 * 2 = 1680
        self.assertAlmostEqual(self.cfg.calc_bank_value(11, 1, 1), 1680.0, places=6)


class TestMechanicsAndPhysics(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = load_game_config(DEFAULT_CONFIG_PATH, DEFAULT_SCHEMA_PATH, validate=True)
        self.arena = load_arena_map(DEFAULT_ARENA_PATH)

    def test_continuous_segment_min_distance_for_tagging(self) -> None:
        # Two players passing each other mid-tick at 20px separation (< 40px tag range)
        d = segment_min_distance(0.0, 0.0, 100.0, 0.0, 100.0, 20.0, 0.0, 20.0)
        self.assertAlmostEqual(d, 20.0, places=6)
        self.assertLessEqual(d, self.cfg.tag_range_px)

        # Parallel paths 50px apart (> 40px tag range)
        d2 = segment_min_distance(0.0, 0.0, 100.0, 0.0, 0.0, 50.0, 100.0, 50.0)
        self.assertAlmostEqual(d2, 50.0, places=6)
        self.assertGreater(d2, self.cfg.tag_range_px)

    def test_door_lock_blocks_rival_entry_but_allows_intruder_exit(self) -> None:
        bases = [
            BaseState(base_idx=i, pedestals=[None] * 6, insured_until=[0.0] * 6)
            for i in range(6)
        ]
        # Lock base 0 until t=55.0
        bases[0].lock_until = 55.0
        bases[0].lock_ready_at = 115.0

        # Rival (player 1) outside base 0 tries to walk to base 0 pedestal 0
        b0 = self.arena.bases[0]
        rival = PlayerState(
            idx=1,
            archetype=ARCHETYPES[0],
            x=b0.outer_threshold[0],
            y=b0.outer_threshold[1] + 10.0,
            x0=b0.outer_threshold[0],
            y0=b0.outer_threshold[1] + 10.0,
            cash=100.0,
        )
        nx, ny, blocked = _step_player_with_walls(
            self.arena, bases, rival, b0.pedestals[0][0], b0.pedestals[0][1], 50.0, t=20.0
        )
        self.assertTrue(blocked)
        self.assertGreater(ny, b0.door_y)  # Did not cross inward into locked base

        # Owner (player 0) CAN still enter their own locked base
        owner = PlayerState(
            idx=0,
            archetype=ARCHETYPES[0],
            x=b0.outer_threshold[0],
            y=b0.outer_threshold[1] + 10.0,
            x0=b0.outer_threshold[0],
            y0=b0.outer_threshold[1] + 10.0,
            cash=100.0,
        )
        _, ny_owner, blocked_owner = _step_player_with_walls(
            self.arena, bases, owner, b0.pedestals[0][0], b0.pedestals[0][1], 100.0, t=20.0
        )
        self.assertFalse(blocked_owner)
        self.assertLess(ny_owner, b0.door_y)

        # Intruder ALREADY inside base 0 when lock activates CAN still exit (expelsIntruders=False)
        intruder = PlayerState(
            idx=1,
            archetype=ARCHETYPES[0],
            x=b0.spawn[0],
            y=b0.spawn[1],
            x0=b0.spawn[0],
            y0=b0.spawn[1],
            cash=100.0,
        )
        _, ny_exit, blocked_exit = _step_player_with_walls(
            self.arena, bases, intruder, 960.0, 640.0, 200.0, t=20.0
        )
        self.assertFalse(blocked_exit)
        self.assertGreater(ny_exit, b0.door_y)  # Successfully exited into plaza

    def test_carrying_entry_never_oscillates_at_doorstep(self) -> None:
        bases = [
            BaseState(base_idx=i, pedestals=[None] * 6, insured_until=[0.0] * 6)
            for i in range(6)
        ]
        # Test both top base (0) and bottom base (3) at carry step budget (30px)
        for base_idx, start_y in ((0, 318.6), (3, 961.4)):
            b = self.arena.bases[base_idx]
            p = PlayerState(
                idx=base_idx,
                archetype=ARCHETYPES[0],
                x=b.door_center[0] + 4.4,
                y=start_y,
                x0=b.door_center[0] + 4.4,
                y0=start_y,
                cash=100.0,
            )
            reached = False
            for step in range(8):
                nx, ny, blocked = _step_player_with_walls(
                    self.arena, bases, p, b.inner_threshold[0], b.inner_threshold[1], 30.0, t=step * 0.25
                )
                self.assertFalse(blocked)
                p.x, p.y = nx, ny
                if self.arena.is_inside_base_interior(base_idx, p.x, p.y):
                    reached = True
                    break
            self.assertTrue(reached, f"Player stuck entering base {base_idx} at ({p.x}, {p.y})")

    def test_determinism_and_player_counts(self) -> None:
        r1 = simulate_round(self.cfg, self.arena, seed=12345, num_players=6)
        r2 = simulate_round(self.cfg, self.arena, seed=12345, num_players=6)
        self.assertEqual(r1.winner_idx, r2.winner_idx)
        self.assertEqual(r1.total_steals, r2.total_steals)
        self.assertEqual(r1.total_tags, r2.total_tags)
        self.assertEqual(r1.spawns_total, r2.spawns_total)
        for p1, p2 in zip(r1.players, r2.players):
            self.assertEqual(p1.net_worth, p2.net_worth)
            self.assertEqual(p1.final_cash, p2.final_cash)

        # Works for 4, 5, and 6 players
        for n in (4, 5, 6):
            res = simulate_round(self.cfg, self.arena, seed=77 + n, num_players=n)
            self.assertEqual(len(res.players), n)
            # Every player has finite non-negative net worth
            for p in res.players:
                self.assertGreaterEqual(p.net_worth, 0.0)
                self.assertLessEqual(p.pedestal_count, self.cfg.pedestals_per_base)

    def test_conveyor_spawn_count_matches_round_duration(self) -> None:
        res = simulate_round(self.cfg, self.arena, seed=99, num_players=6)
        # 300s / 4s = 75 spawns (t=0, 4, ..., 296)
        self.assertLessEqual(res.spawns_total, int(self.cfg.round_duration_s / self.cfg.spawn_interval_s))
        self.assertGreaterEqual(res.spawns_total, 70)
        # Total accounted creatures = bought + expired + at most maxVisibleItems still on belt
        accounted = sum(res.buys_by_rarity) + sum(res.expired_by_rarity)
        self.assertGreaterEqual(res.spawns_total - accounted, 0)
        self.assertLessEqual(res.spawns_total - accounted, self.cfg.max_visible_items)

    def test_lock_uptime_never_exceeds_theoretical_cycle_cap(self) -> None:
        res = simulate_round(self.cfg, self.arena, seed=2025, num_players=6)
        # Max locks in 300s with 45s lock + 60s recharge (105s cycle): starts at 0, 105, 210 -> at most 3 locks (135s)
        max_locks = int(self.cfg.round_duration_s // (self.cfg.lock_duration_s + self.cfg.lock_recharge_s)) + 1
        max_locked_s = max_locks * self.cfg.lock_duration_s
        for p in res.players:
            self.assertLessEqual(p.locks_used, max_locks)
            self.assertLessEqual(p.locked_time_s, max_locked_s + 0.5)

    def test_insurance_payouts_never_exceed_insured_triggers(self) -> None:
        # Run 25 rounds and verify insurance accounting invariants
        total_bought = 0
        total_triggers = 0
        for s in range(25):
            res = simulate_round(self.cfg, self.arena, seed=500 + s, num_players=6)
            for p in res.players:
                self.assertAlmostEqual(
                    p.insurance_premiums_paid,
                    p.insurance_bought * self.cfg.insurance_cost,
                    places=6,
                )
                self.assertLessEqual(p.insurance_triggers, p.insurance_bought)
                if p.insurance_triggers == 0:
                    self.assertEqual(p.insurance_payouts, 0.0)
                total_bought += p.insurance_bought
                total_triggers += p.insurance_triggers
        self.assertGreater(total_bought, 0)

    def test_parallel_workers_match_single_worker_bit_for_bit(self) -> None:
        s1, _ = run_batch(
            DEFAULT_CONFIG_PATH, DEFAULT_ARENA_PATH, rounds=20, seed=101, num_players=6, workers=1
        )
        s4, _ = run_batch(
            DEFAULT_CONFIG_PATH, DEFAULT_ARENA_PATH, rounds=20, seed=101, num_players=6, workers=4
        )
        # Drop timing metadata before exact equality comparison
        s1["meta"].pop("elapsed_s")
        s1["meta"].pop("ms_per_round")
        s4["meta"].pop("elapsed_s")
        s4["meta"].pop("ms_per_round")
        self.assertEqual(s1, s4)

    def test_end_of_round_returns_carried_creatures_and_net_worth(self) -> None:
        # Run a very short 10s round with custom config copy so we exercise round-end logic
        raw = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
        raw["session"]["roundDurationMs"] = 10000
        tmp_path = Path("/tmp/test_short_round_cfg.json")
        tmp_path.write_text(json.dumps(raw), encoding="utf-8")
        try:
            short_cfg = load_game_config(tmp_path, DEFAULT_SCHEMA_PATH, validate=True)
            res = simulate_round(short_cfg, self.arena, seed=7, num_players=6)
            for p in res.players:
                expected_nw = p.final_cash + p.pedestal_bank_value + p.carried_bank_value
                self.assertAlmostEqual(p.net_worth, expected_nw, places=6)
        finally:
            tmp_path.unlink(missing_ok=True)


class TestBeltDirectionModes(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = load_game_config(DEFAULT_CONFIG_PATH, DEFAULT_SCHEMA_PATH, validate=True)
        self.arena = load_arena_map(DEFAULT_ARENA_PATH)
        self.belt = self.arena.belt
        self.dummy_creature = Creature(
            cid=1,
            species_id=0,
            rarity_id=0,
            mutation_id=0,
            price=20.0,
            income_per_sec=0.6,
            bank_value=14.0,
        )

    def _make_item(self, belt_mode: str, spawn_idx: int, spawn_time: float = 0.0) -> BeltItem:
        start_x, end_x = belt_item_endpoints(self.belt, belt_mode, spawn_idx)
        return BeltItem(
            creature=self.dummy_creature,
            spawn_time=spawn_time,
            expire_time=spawn_time + self.cfg.ride_duration_s,
            start_x=start_x,
            end_x=end_x,
            y=self.belt.start_y,
        )

    def test_ltr_reproduces_previous_spawn_position_and_trajectory(self) -> None:
        for spawn_idx in range(6):
            item = self._make_item("ltr", spawn_idx)
            self.assertEqual(item.start_x, self.belt.start_x)
            self.assertEqual(item.end_x, self.belt.end_x)
            for frac in (0.0, 0.25, 0.5, 0.75, 1.0):
                self.assertEqual(
                    item.position_at_fraction(frac),
                    self.belt.position_at_fraction(frac),
                )

    def test_alternating_switches_start_and_end_each_spawn(self) -> None:
        for spawn_idx in range(6):
            item = self._make_item("alternating", spawn_idx)
            if spawn_idx % 2 == 0:
                self.assertEqual(item.start_x, self.belt.start_x)
                self.assertEqual(item.end_x, self.belt.end_x)
                self.assertEqual(item.position_at_fraction(0.0), (self.belt.start_x, self.belt.start_y))
                self.assertEqual(item.position_at_fraction(1.0), (self.belt.end_x, self.belt.start_y))
            else:
                self.assertEqual(item.start_x, self.belt.end_x)
                self.assertEqual(item.end_x, self.belt.start_x)
                self.assertEqual(item.position_at_fraction(0.0), (self.belt.end_x, self.belt.start_y))
                self.assertEqual(item.position_at_fraction(1.0), (self.belt.start_x, self.belt.start_y))
            # Midpoint matches at frac=0.5 in both directions
            mid_x = 0.5 * (self.belt.start_x + self.belt.end_x)
            self.assertAlmostEqual(item.position_at_fraction(0.5)[0], mid_x, places=6)

    def test_center_starts_at_midpoint_and_alternates_target_ends(self) -> None:
        mid_x = 0.5 * (self.belt.start_x + self.belt.end_x)
        for spawn_idx in range(6):
            item = self._make_item("center", spawn_idx)
            self.assertAlmostEqual(item.start_x, mid_x, places=6)
            self.assertAlmostEqual(item.position_at_fraction(0.0)[0], mid_x, places=6)
            if spawn_idx % 2 == 0:
                self.assertEqual(item.end_x, self.belt.end_x)
                self.assertGreater(item.position_at_fraction(0.5)[0], mid_x)
            else:
                self.assertEqual(item.end_x, self.belt.start_x)
                self.assertLess(item.position_at_fraction(0.5)[0], mid_x)

    def test_all_modes_keep_items_inside_belt_rect(self) -> None:
        rect = self.belt.px_rect
        ride_s = self.cfg.ride_duration_s
        for mode in BELT_MODES:
            for spawn_idx in range(6):
                item = self._make_item(mode, spawn_idx, spawn_time=10.0)
                # Sample across before-spawn, entire ride, and after-expiry
                for step in range(-2, int(ride_s / 0.25) + 4):
                    t = 10.0 + step * 0.25
                    x, y = item.position_at_time(t)
                    self.assertTrue(
                        rect.contains(x, y),
                        f"mode={mode} spawn_idx={spawn_idx} t={t} pos=({x}, {y}) outside belt rect {rect}",
                    )

    def test_intercept_tracks_moving_items_in_all_modes(self) -> None:
        # Right-side player (Base 2 outer threshold) should reach a fresh odd alternating spawn quickly
        b2_ox, b2_oy = self.arena.bases[2].outer_threshold
        odd_alt = self._make_item("alternating", spawn_idx=1, spawn_time=0.0)
        ok, travel_t, ix, iy = _intercept_belt_item(
            self.arena, self.cfg, b2_ox, b2_oy, -1, odd_alt, now_t=0.0
        )
        self.assertTrue(ok)
        self.assertLess(travel_t, 3.0)
        # Item moves left from end_x, so intercept_x < end_x and inside belt rect
        self.assertLess(ix, self.belt.end_x)
        self.assertTrue(self.belt.px_rect.contains(ix, iy))

        # Middle-side player (Base 1 outer threshold) should reach a center spawn quickly
        b1_ox, b1_oy = self.arena.bases[1].outer_threshold
        for spawn_idx in (0, 1):
            c_item = self._make_item("center", spawn_idx=spawn_idx, spawn_time=0.0)
            ok_c, travel_c, c_ix, c_iy = _intercept_belt_item(
                self.arena, self.cfg, b1_ox, b1_oy, -1, c_item, now_t=0.0
            )
            self.assertTrue(ok_c)
            self.assertLess(travel_c, 3.0)
            self.assertTrue(self.belt.px_rect.contains(c_ix, c_iy))

    def test_simulate_round_and_parallel_determinism_for_all_belt_modes(self) -> None:
        for mode in BELT_MODES:
            r1 = simulate_round(self.cfg, self.arena, seed=42, num_players=6, belt_mode=mode)
            r2 = simulate_round(self.cfg, self.arena, seed=42, num_players=6, belt_mode=mode)
            self.assertEqual(r1.belt_mode, mode)
            self.assertEqual(r1.winner_idx, r2.winner_idx)
            self.assertEqual(
                [p.net_worth for p in r1.players], [p.net_worth for p in r2.players]
            )

            s1, _ = run_batch(
                DEFAULT_CONFIG_PATH,
                DEFAULT_ARENA_PATH,
                rounds=8,
                seed=77,
                num_players=6,
                workers=1,
                belt_mode=mode,
            )
            s2, _ = run_batch(
                DEFAULT_CONFIG_PATH,
                DEFAULT_ARENA_PATH,
                rounds=8,
                seed=77,
                num_players=6,
                workers=2,
                belt_mode=mode,
            )
            self.assertEqual(s1["meta"]["belt_mode"], mode)
            s1["meta"].pop("elapsed_s")
            s1["meta"].pop("ms_per_round")
            s2["meta"].pop("elapsed_s")
            s2["meta"].pop("ms_per_round")
            self.assertEqual(s1, s2)

        with self.assertRaises(ValueError):
            simulate_round(self.cfg, self.arena, seed=42, num_players=6, belt_mode="invalid")


class TestLiveSettings(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = load_game_config(DEFAULT_CONFIG_PATH, DEFAULT_SCHEMA_PATH, validate=True)
        self.arena = load_arena_map(DEFAULT_ARENA_PATH)

    def test_live_belt_starts_in_the_middle_at_full_speed(self) -> None:
        belt = self.arena.belt
        full_speed = belt.length_px / self.cfg.ride_duration_s
        for spawn_idx in range(4):
            start_x, end_x = belt_item_endpoints(belt, "live", spawn_idx)
            self.assertEqual((start_x, end_x), belt_item_endpoints(belt, "center", spawn_idx))
            self.assertAlmostEqual(abs(end_x - start_x) / belt_ride_s(self.cfg, "live"), full_speed)

    def test_idle_seats_never_act_and_the_rest_play_on(self) -> None:
        res = simulate_round(
            self.cfg, self.arena, seed=5, num_players=4, belt_mode="live", idle_seats=frozenset({0})
        )
        idle, *others = res.players
        self.assertEqual(idle.archetype, "idle")
        self.assertEqual(idle.net_worth, self.cfg.starting_cash)
        self.assertEqual((idle.buys, idle.grabs, idle.tags_made, idle.locks_used), (0, 0, 0, 0))
        for player in others:
            self.assertGreater(player.net_worth, self.cfg.starting_cash)
        with self.assertRaises(ValueError):
            simulate_round(self.cfg, self.arena, seed=5, num_players=4, idle_seats=frozenset({4}))

    def test_live_settings_do_not_depend_on_worker_count(self) -> None:
        summaries = []
        for workers in (1, 2):
            summary, _ = run_batch(
                DEFAULT_CONFIG_PATH,
                DEFAULT_ARENA_PATH,
                rounds=64,
                seed=9,
                workers=workers,
                num_players=6,
                belt_mode="live",
                interact_range_px=40.0,
                idle_seats=CORNERS_EMPTY_SEATS,
            )
            summary["meta"].pop("elapsed_s")
            summary["meta"].pop("ms_per_round")
            summaries.append(summary)
        self.assertEqual(*summaries)

    def test_live_rounds_are_grouped_by_what_happened(self) -> None:
        def result(room_id: int, base: int, is_bot: bool, cash: int, worth: int) -> dict[str, object]:
            return {
                "room_id": room_id,
                "base_idx": base,
                "is_bot": is_bot,
                "final_cash": cash,
                "net_worth": worth,
            }

        export = {
            "rooms": [
                {"id": 1, "status": "settled"},
                {"id": 2, "status": "settled"},
                {"id": 3, "status": "settled"},
                {"id": 4, "status": "ended"},
                {"id": 5, "status": "lobby"},
            ],
            "results": [
                result(1, 0, False, 120_000, 134_000),
                result(1, 1, True, 500_000, 900_000),
                result(2, 0, False, 120_000, 120_000),
                result(2, 1, True, 500_000, 900_000),
                result(3, 0, False, 120_000, 120_000),
                result(3, 1, False, 120_000, 120_000),
                result(4, 0, False, 90_000, 200_000),
                result(4, 1, True, 120_000, 120_000),
            ],
        }
        groups = live_groups(export, starting_cash=120.0)
        self.assertEqual({name: len(rounds) for name, rounds in groups.items()}, {
            "active": 1,
            "idle_human": 1,
            "no_bots": 1,
            "unsettled": 1,
        })
        stats = describe(groups["active"])
        self.assertEqual(stats["net worth, median"], 517.0)
        self.assertAlmostEqual(stats["top / bottom"], 900 / 134)


if __name__ == "__main__":
    unittest.main()
