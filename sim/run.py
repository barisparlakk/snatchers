#!/usr/bin/env python3
"""CLI entrypoint for the Snatchers Monte-Carlo economy simulator.

Usage:
    sim/.venv/bin/python sim/run.py --rounds 5000 --seed 42
    sim/.venv/bin/python sim/run.py --rounds 5000 --seed 42 \
        --config packages/shared/game-config.json \
        --compare sim/proposed-game-config.json
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

# Allow running directly as `python sim/run.py` from repo root without PYTHONPATH=.
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from sim.config import (  # noqa: E402
    DEFAULT_ARENA_PATH,
    DEFAULT_CONFIG_PATH,
    DEFAULT_SCHEMA_PATH,
    ArenaMap,
    GameConfig,
    load_arena_map,
    load_game_config,
)
from sim.engine import (  # noqa: E402
    BELT_MODES,
    DEFAULT_BELT_MODE,
    DEFAULT_DT_S,
    INTERACT_RANGE_PX,
    RoundResult,
    simulate_round,
)
from sim.metrics import aggregate_results  # noqa: E402

# Worker globals (initialized once per worker process for fast multiprocessing)
_W_CFG: GameConfig | None = None
_W_ARENA: ArenaMap | None = None


def _init_worker(config_path_str: str, arena_path_str: str) -> None:
    global _W_CFG, _W_ARENA
    _W_CFG = load_game_config(Path(config_path_str), DEFAULT_SCHEMA_PATH, validate=False)
    _W_ARENA = load_arena_map(Path(arena_path_str))


def _run_chunk(args: tuple[list[int], dict[str, Any]]) -> list[RoundResult]:
    seeds, options = args
    assert _W_CFG is not None and _W_ARENA is not None
    return [simulate_round(_W_CFG, _W_ARENA, s, **options) for s in seeds]


def run_batch(
    config_path: Path,
    arena_path: Path,
    rounds: int,
    seed: int,
    num_players: int,
    workers: int,
    dt: float = DEFAULT_DT_S,
    belt_mode: str = DEFAULT_BELT_MODE,
    interact_range_px: float = INTERACT_RANGE_PX,
    idle_seats: frozenset[int] = frozenset(),
) -> tuple[dict[str, Any], list[RoundResult]]:
    """Run `rounds` deterministic simulations and return (summary_dict, raw_results)."""
    if belt_mode not in BELT_MODES:
        raise ValueError(f"Unknown belt_mode {belt_mode!r}; expected one of {BELT_MODES}")
    cfg = load_game_config(config_path, DEFAULT_SCHEMA_PATH, validate=True)
    arena = load_arena_map(arena_path)

    # Exact per-round derived seeds ensure identical output for any worker count
    seeds = [seed * 1_000_003 + i for i in range(rounds)]
    options: dict[str, Any] = {
        "num_players": num_players,
        "dt": dt,
        "belt_mode": belt_mode,
        "interact_range_px": interact_range_px,
        "idle_seats": idle_seats,
    }
    t0 = time.perf_counter()

    if workers <= 1 or rounds < 64:
        results = [simulate_round(cfg, arena, s, **options) for s in seeds]
    else:
        n_workers = min(workers, rounds)
        chunk_size = max(1, (rounds + n_workers * 4 - 1) // (n_workers * 4))
        chunks = [
            (seeds[i : i + chunk_size], options)
            for i in range(0, rounds, chunk_size)
        ]
        results = []
        with concurrent.futures.ProcessPoolExecutor(
            max_workers=n_workers,
            initializer=_init_worker,
            initargs=(str(config_path), str(arena_path)),
        ) as ex:
            for part in ex.map(_run_chunk, chunks):
                results.extend(part)

    elapsed = time.perf_counter() - t0
    summary = aggregate_results(results, cfg, elapsed)
    return summary, results


def format_summary_text(label: str, s: dict[str, Any]) -> str:
    m = s["meta"]
    nw = s["net_worth"]
    st = s["steals"]
    fr = s["first_raid"]
    lg = s["legendary"]
    rb = s["rainbow"]
    lk = s["locks"]
    ins = s["insurance"]

    lines = [
        f"=== {label} ({m['rounds']} rounds, {m['num_players']} players, belt={m.get('belt_mode', 'ltr')}, {m['elapsed_s']:.2f}s / {m['ms_per_round']:.2f} ms/rd) ===",
        f"  Net worth     : mean={nw['mean']:.0f}  median={nw['median']:.0f}  p10={nw['p10']:.0f}  p90={nw['p90']:.0f}  winner_mean={nw['winner_mean']:.0f}",
        f"  Spread        : Gini={nw['gini_mean']:.3f}  top/med={nw['top_to_median_median']:.2f}x  top/bot={nw['top_to_bottom_median']:.2f}x  cash_share={nw['cash_share_pct']:.1f}%",
        f"  Steals        : grabs/rd={st['grabs_per_round']:.2f}  steals/rd={st['steals_per_round']:.2f}  tags/rd={st['tags_per_round']:.2f}  tag_rate={st['tag_rate_pct']:.1f}%  steal_rounds={st['rounds_with_steal_pct']:.1f}%",
        f"  First raid    : mean={fr['mean_s']:.1f}s  median={fr['median_s']:.1f}s  p90={fr['p90_s']:.1f}s  <=60s={fr['under_60s_pct']:.1f}%  <=90s={fr['under_90s_pct']:.1f}%",
        f"  Legendary     : spawn/rd={lg['spawned_per_round']:.2f}  bought={lg['buy_rate_pct']:.1f}%  expired={lg['expiry_rate_pct']:.1f}%  stolen/rd={lg['stolen_per_round']:.2f}  owner_win={lg['owner_win_rate_pct']:.1f}%  NW_mult={lg['owner_nw_multiplier']:.2f}x",
        f"  Rainbow       : owners={rb['owner_players']}  owner_win={rb['owner_win_rate_pct']:.1f}%  NW_mult={rb['owner_nw_multiplier']:.2f}x",
        f"  Door locks    : locks/p/rd={lk['locks_per_player_per_round']:.2f}  uptime={lk['lock_uptime_pct']:.1f}% (cap {lk['theoretical_max_uptime_pct']:.1f}%)  blocked/rd={lk['raids_blocked_per_round']:.2f}",
        f"  Insurance     : policies/rd={ins['policies_per_round']:.2f}  triggers/rd={ins['triggers_per_round']:.2f} ({ins['trigger_rate_pct']:.1f}%)  loss_ratio={ins['loss_ratio']:.2f}  net_EV={ins['net_ev_per_policy']:+.1f}  avg_BV={ins['mean_insured_bank_value']:.0f}",
        "  Base fairness :",
    ]
    for b in s["fairness"]["by_base_slot"]:
        lines.append(
            f"    Base {b['base_idx']}: win={b['win_rate_pct']:5.2f}%  mean_NW={b['mean_net_worth']:7.0f}  "
            f"buys/rd={b['buys_per_round']:.2f}  steals/rd={b['steals_completed_per_round']:.2f}  "
            f"stolen_from/rd={b['stolen_from_per_round']:.2f}"
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Snatchers Monte-Carlo economy simulator")
    parser.add_argument("--rounds", type=int, default=5000, help="Number of rounds to simulate (default: 5000)")
    parser.add_argument("--seed", type=int, default=42, help="Deterministic RNG seed (default: 42)")
    parser.add_argument("--players", type=int, default=6, help="Players per room, 4-6 (default: 6)")
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_CONFIG_PATH,
        help="Path to game-config.json (default: packages/shared/game-config.json)",
    )
    parser.add_argument(
        "--compare",
        type=Path,
        default=None,
        help="Optional second config path (e.g., sim/proposed-game-config.json) to compare side-by-side",
    )
    parser.add_argument(
        "--arena",
        type=Path,
        default=DEFAULT_ARENA_PATH,
        help="Path to arena.json (default: packages/shared/map/arena.json)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=max(1, os.cpu_count() or 1),
        help="Worker processes (default: CPU count; deterministic across any worker count)",
    )
    parser.add_argument("--dt", type=float, default=DEFAULT_DT_S, help="Simulation tick size in seconds (default: 0.25)")
    parser.add_argument(
        "--belt-mode",
        choices=BELT_MODES,
        default=DEFAULT_BELT_MODE,
        help="Conveyor spawn direction mode: ltr (default), alternating, center, or live (what the program does)",
    )
    parser.add_argument(
        "--interact-range",
        type=float,
        default=INTERACT_RANGE_PX,
        help="Reach for buying, grabbing and the kiosk in px (default: 48; the program enforces 40)",
    )
    parser.add_argument(
        "--idle-seats",
        type=int,
        nargs="*",
        default=[],
        help="Seats whose player never acts, e.g. --idle-seats 0",
    )
    parser.add_argument(
        "--charts-dir",
        type=Path,
        default=None,
        help="Optional directory to write comparison PNG charts (requires --compare)",
    )
    parser.add_argument("--json-out", type=Path, default=None, help="Optional path to write full JSON summary")
    args = parser.parse_args(argv)

    base_summary, base_results = run_batch(
        config_path=args.config,
        arena_path=args.arena,
        rounds=args.rounds,
        seed=args.seed,
        num_players=args.players,
        workers=args.workers,
        dt=args.dt,
        belt_mode=args.belt_mode,
        interact_range_px=args.interact_range,
        idle_seats=frozenset(args.idle_seats),
    )
    print(format_summary_text(f"Config: {args.config.name}", base_summary))

    output: dict[str, Any] = {"baseline": base_summary}
    if args.compare is not None:
        comp_summary, comp_results = run_batch(
            config_path=args.compare,
            arena_path=args.arena,
            rounds=args.rounds,
            seed=args.seed,
            num_players=args.players,
            workers=args.workers,
            dt=args.dt,
            belt_mode=args.belt_mode,
            interact_range_px=args.interact_range,
            idle_seats=frozenset(args.idle_seats),
        )
        print()
        print(format_summary_text(f"Compare: {args.compare.name}", comp_summary))
        output["proposed"] = comp_summary

        if args.charts_dir is not None:
            from sim.charts import generate_all_charts

            paths = generate_all_charts(
                base_summary, base_results, comp_summary, comp_results, args.charts_dir
            )
            print(f"\nGenerated {len(paths)} charts in {args.charts_dir}")

    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(output, indent=2), encoding="utf-8")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
