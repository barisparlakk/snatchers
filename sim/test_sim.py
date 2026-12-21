"""Unit tests for Snatchers economy simulator rules and contract loading.

Run with:
    sim/.venv/bin/python -m unittest discover -s sim -p "test_*.py" -v
"""

from __future__ import annotations

import copy
import json
import unittest
from pathlib import Path

from sim.config import (
    DEFAULT_ARENA_PATH,
    DEFAULT_CONFIG_PATH,
    DEFAULT_SCHEMA_PATH,
    load_arena_map,
    load_game_config,
    validate_config_against_schema,
)
from sim.engine import (
    BaseState,
    Creature,
    PlayerState,
    ARCHETYPES,
    _step_player_with_walls,
    segment_min_distance,
    simulate_round,
)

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
        broken2["movement"]["carryingSpeedPxPerSec"] = 150  # Mismatches 200 * 0.6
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
        # Pebblehog (0): basePrice=20, baseIncome=1
        # Legendary (3): priceMult=25, incomeMult=25
        # Rainbow (3): incomeMult=10, mutationAffectsBuyPrice=False
        self.assertEqual(self.cfg.calc_price(0, 0, 0), 20.0)
        self.assertEqual(self.cfg.calc_price(0, 3, 3), 500.0)  # Mutation does not raise price
        self.assertEqual(self.cfg.calc_income_per_sec(0, 3, 3), 250.0)  # 1 * 25 * 10
        # Bank value = 50% * 20 * 25 * 10 = 2500
        self.assertEqual(self.cfg.calc_bank_value(0, 3, 3), 2500.0)

        # Quackazoid (11): basePrice=600, baseIncome=28, Rare (1, 3x), Gold (1, 2x)
        self.assertEqual(self.cfg.calc_price(11, 1, 1), 1800.0)
        self.assertEqual(self.cfg.calc_income_per_sec(11, 1, 1), 168.0)
        self.assertEqual(self.cfg.calc_bank_value(11, 1, 1), 1800.0)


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
        from sim.run import run_batch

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


if __name__ == "__main__":
    unittest.main()
