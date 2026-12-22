#!/usr/bin/env python3
"""Compares simulated rounds with rounds that were played on devnet (task B-28).

Usage:
    sim/.venv/bin/python sim/balance_pass.py --live path/to/live-rounds.json

The export holds rows of the `rooms` and `results` tables. It contains player keys, so it stays
out of the repo. This script prints aggregates only. Without `--live` it prints the simulated side.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from sim.config import DEFAULT_ARENA_PATH, DEFAULT_CONFIG_PATH, load_game_config  # noqa: E402
from sim.engine import RoundResult  # noqa: E402
from sim.metrics import gini_coefficient, percentile  # noqa: E402
from sim.run import run_batch  # noqa: E402

MILLI = 1000.0
# How guest rooms are really played: four seats (bases 0 to 3), the program's belt and reach.
LIVE_SETTINGS: dict[str, Any] = {"num_players": 4, "belt_mode": "live", "interact_range_px": 40.0}
CORNERS_EMPTY_SEATS = frozenset({1, 4})


@dataclass(frozen=True, slots=True)
class Seat:
    base: int
    net_worth: float
    cash: float
    is_bot: bool = True


def live_groups(export: dict[str, Any], starting_cash: float) -> dict[str, list[list[Seat]]]:
    """Sorts exported rounds by how much they can tell. A seat that still has exactly the
    starting cash and no creature did nothing all round."""
    seats: dict[int, list[Seat]] = {}
    for row in export["results"]:
        seat = Seat(
            base=row["base_idx"],
            net_worth=row["net_worth"] / MILLI,
            cash=row["final_cash"] / MILLI,
            is_bot=row["is_bot"],
        )
        seats.setdefault(row["room_id"], []).append(seat)

    groups: dict[str, list[list[Seat]]] = {
        "active": [],
        "idle_human": [],
        "no_bots": [],
        "unsettled": [],
    }
    for room in sorted(export["rooms"], key=lambda room: room["id"]):
        played = seats.get(room["id"])
        if not played:
            continue
        humans = [seat for seat in played if not seat.is_bot]
        if room["status"] != "settled":
            groups["unsettled"].append(played)
        elif len(humans) == len(played):
            groups["no_bots"].append(played)
        elif all(is_idle(seat, starting_cash) for seat in humans):
            groups["idle_human"].append(played)
        else:
            groups["active"].append(played)
    return groups


def is_idle(seat: Seat, starting_cash: float) -> bool:
    return seat.net_worth == seat.cash == starting_cash


def sim_seats(results: Iterable[RoundResult]) -> list[list[Seat]]:
    return [
        [
            Seat(base=p.base_idx, net_worth=p.net_worth, cash=p.final_cash)
            for p in result.players
            if p.archetype != "idle"
        ]
        for result in results
    ]


def rank_of(base: int, seats: list[Seat]) -> int:
    own = next(seat.net_worth for seat in seats if seat.base == base)
    return 1 + sum(seat.net_worth > own for seat in seats)


def describe(rounds: list[list[Seat]]) -> dict[str, float]:
    worths = [sorted(seat.net_worth for seat in seats) for seats in rounds]
    everyone = sorted(worth for row in worths for worth in row)

    def median(values: Iterable[float]) -> float:
        return percentile(sorted(values), 50.0)

    return {
        "rounds": len(rounds),
        "net worth, median": median(everyone),
        "net worth, p10": percentile(everyone, 10.0),
        "net worth, p90": percentile(everyone, 90.0),
        "winner's net worth, mean": sum(row[-1] for row in worths) / len(worths),
        "top / median": median(row[-1] / percentile(row, 50.0) for row in worths),
        "top / bottom": median(row[-1] / row[0] for row in worths),
        "Gini": sum(gini_coefficient(row) for row in worths) / len(worths),
        "cash share, %": 100.0
        * sum(seat.cash / seat.net_worth for seats in rounds for seat in seats)
        / len(everyone),
    }


def wins_by_base(rounds: list[list[Seat]]) -> dict[int, int]:
    wins = Counter(max(seats, key=lambda seat: seat.net_worth).base for seats in rounds)
    return {seat: wins[seat] for seat in sorted({s.base for seats in rounds for s in seats})}


def print_table(columns: dict[str, dict[str, float]]) -> None:
    print(f"{'':26}" + "".join(f"{name:>16}" for name in columns))
    for metric in next(iter(columns.values())):
        digits = 0 if metric == "rounds" or "net worth" in metric else 2
        cells = "".join(f"{column[metric]:>16,.{digits}f}" for column in columns.values())
        print(f"{metric:26}{cells}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--live", type=Path, default=None, help="Export of rooms and results rows")
    parser.add_argument("--rounds", type=int, default=5000)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--workers", type=int, default=max(1, os.cpu_count() or 1))
    args = parser.parse_args(argv)

    def simulate(**settings: Any) -> tuple[dict[str, Any], list[list[Seat]]]:
        summary, results = run_batch(
            config_path=args.config,
            arena_path=DEFAULT_ARENA_PATH,
            rounds=args.rounds,
            seed=args.seed,
            workers=args.workers,
            **{**LIVE_SETTINGS, **settings},
        )
        return summary, sim_seats(results)

    summary, matched = simulate()
    _, corners = simulate(num_players=6, idle_seats=CORNERS_EMPTY_SEATS)
    columns = {"sim": describe(matched)}

    groups: dict[str, list[list[Seat]]] = {}
    if args.live is not None:
        export = json.loads(args.live.read_text(encoding="utf-8"))
        starting_cash = load_game_config(args.config).starting_cash
        groups = live_groups(export, starting_cash)
        print("Live rounds:", {name: len(rounds) for name, rounds in groups.items()})
        columns["live, active"] = describe(groups["active"])
    print_table(columns)

    steals = summary["steals"]
    buys = sum(base["buys_per_round"] for base in summary["fairness"]["by_base_slot"])
    print(
        f"\nSim per round: {buys:.1f} buys, {steals['grabs_per_round']:.1f} grabs, "
        f"{steals['steals_per_round']:.1f} steals, {steals['tags_per_round']:.1f} tags; "
        f"{steals['steal_success_rate_pct']:.0f}% of grabs become steals; "
        f"{steals['winner_had_steal_pct']:.0f}% of winners stole"
    )

    def shares(rounds: list[list[Seat]]) -> str:
        return ", ".join(
            f"base {base} {100 * wins / len(rounds):.0f}%"
            for base, wins in wins_by_base(rounds).items()
        )

    print("Sim wins, bases 0-3:    ", shares(matched))
    print("Sim wins, four corners: ", shares(corners))
    ranks = Counter(rank_of(0, seats) for seats in matched)
    print(
        "Sim placement of base 0:",
        ", ".join(f"#{rank} {100 * ranks[rank] / len(matched):.0f}%" for rank in range(1, 5)),
    )

    if groups:
        settled = groups["active"] + groups["idle_human"]
        print("Live wins by base:      ", wins_by_base(settled), "of", len(settled))
        human_ranks = Counter(
            rank_of(seat.base, seats)
            for seats in groups["active"]
            for seat in seats
            if not seat.is_bot
        )
        print("Live placement of the human seat:", dict(sorted(human_ranks.items())))
        for label, is_bot in (("bots", True), ("human", False)):
            worths = sorted(
                seat.net_worth for seats in groups["active"] for seat in seats if seat.is_bot == is_bot
            )
            print(f"Live net worth, {label}: median {percentile(worths, 50.0):,.0f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
