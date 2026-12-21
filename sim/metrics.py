"""Metric aggregation and statistical summaries for Snatchers simulation runs."""

from __future__ import annotations

import math
from typing import Any

from sim.config import GameConfig
from sim.engine import RoundResult


def percentile(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    if p <= 0.0:
        return sorted_vals[0]
    if p >= 100.0:
        return sorted_vals[-1]
    k = (len(sorted_vals) - 1) * (p / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return sorted_vals[f]
    return sorted_vals[f] + (k - f) * (sorted_vals[c] - sorted_vals[f])


def gini_coefficient(values: list[float]) -> float:
    n = len(values)
    if n == 0:
        return 0.0
    s = sorted(max(0.0, v) for v in values)
    total = sum(s)
    if total <= 0.0:
        return 0.0
    weighted = 0.0
    for i, v in enumerate(s, start=1):
        weighted += (2 * i - n - 1) * v
    return weighted / (n * total)


def aggregate_results(
    results: list[RoundResult], cfg: GameConfig, elapsed_s: float
) -> dict[str, Any]:
    """Compute full economy report metrics from a batch of simulated rounds."""
    n_rounds = len(results)
    if n_rounds == 0:
        raise ValueError("Cannot aggregate zero rounds")

    n_players = results[0].num_players
    n_rarities = len(cfg.rarities)
    n_mutations = len(cfg.mutations)

    all_nw: list[float] = []
    all_cash: list[float] = []
    all_ped_bv: list[float] = []
    winner_nw: list[float] = []
    median_nw_per_round: list[float] = []
    top_to_median_ratios: list[float] = []
    top_to_bottom_ratios: list[float] = []
    round_ginis: list[float] = []
    cash_shares: list[float] = []

    base_wins = [0] * cfg.base_slot_count
    base_nw_sums = [0.0] * cfg.base_slot_count
    base_counts = [0] * cfg.base_slot_count
    base_buys = [0] * cfg.base_slot_count
    base_grabs = [0] * cfg.base_slot_count
    base_steals_completed = [0] * cfg.base_slot_count
    base_stolen_from = [0] * cfg.base_slot_count

    arch_wins: dict[str, int] = {}
    arch_nw_sums: dict[str, float] = {}
    arch_counts: dict[str, int] = {}

    grabs_list: list[float] = []
    steals_list: list[float] = []
    tags_list: list[float] = []
    blocked_list: list[float] = []
    stolen_bv_list: list[float] = []

    first_raids: list[float] = []
    first_steals: list[float] = []
    raids_under_60 = 0
    raids_under_90 = 0
    rounds_with_steal = 0
    winner_had_steal = 0

    spawns_by_rarity = [0] * n_rarities
    buys_by_rarity = [0] * n_rarities
    expired_by_rarity = [0] * n_rarities
    spawns_by_mutation = [0] * n_mutations
    buys_by_mutation = [0] * n_mutations

    leg_spawned = 0
    leg_bought = 0
    leg_expired = 0
    leg_stolen = 0
    rounds_with_leg_bought = 0
    rounds_with_leg_owner = 0
    leg_owner_wins = 0
    leg_owner_players = 0
    leg_owner_nw_sum = 0.0
    non_leg_owner_players = 0
    non_leg_owner_nw_sum = 0.0

    rb_owner_players = 0
    rb_owner_wins = 0
    rb_owner_nw_sum = 0.0
    non_rb_owner_nw_sum = 0.0
    non_rb_owner_players = 0

    total_locks = 0
    total_locked_s = 0.0
    total_ins_bought = 0
    total_ins_prem = 0.0
    total_ins_triggers = 0
    total_ins_payouts = 0.0
    total_ins_bv_sum = 0.0

    curve_len = len(results[0].mean_net_worth_curve)
    nw_curve_sum = [0.0] * curve_len
    cash_curve_sum = [0.0] * curve_len
    ped_curve_sum = [0.0] * curve_len
    steal_curve_sum = [0.0] * curve_len

    for r in results:
        r_nws = sorted(p.net_worth for p in r.players)
        w_nw = r.players[r.winner_idx].net_worth
        med_nw = percentile(r_nws, 50.0)
        min_nw = r_nws[0]

        winner_nw.append(w_nw)
        median_nw_per_round.append(med_nw)
        if med_nw > 0:
            top_to_median_ratios.append(w_nw / med_nw)
        if min_nw > 0:
            top_to_bottom_ratios.append(w_nw / min_nw)
        round_ginis.append(gini_coefficient(r_nws))

        any_leg_owner = False
        for p in r.players:
            all_nw.append(p.net_worth)
            all_cash.append(p.final_cash)
            all_ped_bv.append(p.pedestal_bank_value + p.carried_bank_value)
            if p.net_worth > 0:
                cash_shares.append(p.final_cash / p.net_worth)

            base_nw_sums[p.base_idx] += p.net_worth
            base_counts[p.base_idx] += 1
            base_buys[p.base_idx] += p.buys
            base_grabs[p.base_idx] += p.grabs
            base_steals_completed[p.base_idx] += p.steals_completed
            base_stolen_from[p.base_idx] += p.stolen_from
            if p.base_idx == r.winner_idx:
                base_wins[p.base_idx] += 1

            arch_counts[p.archetype] = arch_counts.get(p.archetype, 0) + 1
            arch_nw_sums[p.archetype] = arch_nw_sums.get(p.archetype, 0.0) + p.net_worth
            if p.base_idx == r.winner_idx:
                arch_wins[p.archetype] = arch_wins.get(p.archetype, 0) + 1

            if p.has_legendary:
                any_leg_owner = True
                leg_owner_players += 1
                leg_owner_nw_sum += p.net_worth
                if p.base_idx == r.winner_idx:
                    leg_owner_wins += 1
            else:
                non_leg_owner_players += 1
                non_leg_owner_nw_sum += p.net_worth

            if p.has_rainbow:
                rb_owner_players += 1
                rb_owner_nw_sum += p.net_worth
                if p.base_idx == r.winner_idx:
                    rb_owner_wins += 1
            else:
                non_rb_owner_players += 1
                non_rb_owner_nw_sum += p.net_worth

            total_locks += p.locks_used
            total_locked_s += p.locked_time_s
            total_ins_bought += p.insurance_bought
            total_ins_prem += p.insurance_premiums_paid
            total_ins_triggers += p.insurance_triggers
            total_ins_payouts += p.insurance_payouts
            total_ins_bv_sum += p.insured_bank_value_sum

        if any_leg_owner:
            rounds_with_leg_owner += 1
        if r.legendaries_bought > 0:
            rounds_with_leg_bought += 1

        grabs_list.append(float(r.total_grabs))
        steals_list.append(float(r.total_steals))
        tags_list.append(float(r.total_tags))
        blocked_list.append(float(r.raids_blocked_by_lock))
        stolen_bv_list.append(r.total_stolen_bank_value)

        if r.total_steals > 0:
            rounds_with_steal += 1
        if r.players[r.winner_idx].steals_completed > 0:
            winner_had_steal += 1

        if r.first_raid_time_s is not None:
            first_raids.append(r.first_raid_time_s)
            if r.first_raid_time_s <= 60.0:
                raids_under_60 += 1
            if r.first_raid_time_s <= 90.0:
                raids_under_90 += 1
        if r.first_steal_time_s is not None:
            first_steals.append(r.first_steal_time_s)

        for i in range(n_rarities):
            spawns_by_rarity[i] += r.spawns_by_rarity[i]
            buys_by_rarity[i] += r.buys_by_rarity[i]
            expired_by_rarity[i] += r.expired_by_rarity[i]
        for i in range(n_mutations):
            spawns_by_mutation[i] += r.spawns_by_mutation[i]
            buys_by_mutation[i] += r.buys_by_mutation[i]

        leg_spawned += r.legendaries_spawned
        leg_bought += r.legendaries_bought
        leg_expired += r.legendaries_expired
        leg_stolen += r.legendaries_stolen

        for k in range(curve_len):
            nw_curve_sum[k] += r.mean_net_worth_curve[k]
            cash_curve_sum[k] += r.mean_cash_curve[k]
            ped_curve_sum[k] += r.mean_pedestals_curve[k]
            steal_curve_sum[k] += r.cumulative_steals_curve[k]

    all_nw_sorted = sorted(all_nw)
    winner_nw_sorted = sorted(winner_nw)
    first_raids_sorted = sorted(first_raids)
    first_steals_sorted = sorted(first_steals)
    steals_sorted = sorted(steals_list)
    ratios_sorted = sorted(top_to_median_ratios)

    total_grabs = sum(grabs_list)
    total_steals = sum(steals_list)
    total_tags = sum(tags_list)
    total_player_rounds = n_rounds * n_players

    rarity_summary = []
    for i, rdef in enumerate(cfg.rarities):
        sp = spawns_by_rarity[i]
        bu = buys_by_rarity[i]
        ex = expired_by_rarity[i]
        rarity_summary.append(
            {
                "key": rdef.key,
                "name": rdef.name,
                "spawns_per_round": sp / n_rounds,
                "buys_per_round": bu / n_rounds,
                "expired_per_round": ex / n_rounds,
                "buy_rate_pct": (bu / sp * 100.0) if sp > 0 else 0.0,
                "expiry_rate_pct": (ex / sp * 100.0) if sp > 0 else 0.0,
            }
        )

    mutation_summary = []
    for i, mdef in enumerate(cfg.mutations):
        sp = spawns_by_mutation[i]
        bu = buys_by_mutation[i]
        mutation_summary.append(
            {
                "key": mdef.key,
                "name": mdef.name,
                "spawns_per_round": sp / n_rounds,
                "buys_per_round": bu / n_rounds,
                "buy_rate_pct": (bu / sp * 100.0) if sp > 0 else 0.0,
            }
        )

    base_slot_summary = []
    for bidx in range(n_players):
        cnt = base_counts[bidx]
        base_slot_summary.append(
            {
                "base_idx": bidx,
                "win_rate_pct": (base_wins[bidx] / n_rounds * 100.0),
                "mean_net_worth": (base_nw_sums[bidx] / cnt) if cnt > 0 else 0.0,
                "buys_per_round": (base_buys[bidx] / cnt) if cnt > 0 else 0.0,
                "grabs_per_round": (base_grabs[bidx] / cnt) if cnt > 0 else 0.0,
                "steals_completed_per_round": (
                    (base_steals_completed[bidx] / cnt) if cnt > 0 else 0.0
                ),
                "stolen_from_per_round": (
                    (base_stolen_from[bidx] / cnt) if cnt > 0 else 0.0
                ),
            }
        )

    archetype_summary = []
    for name in sorted(arch_counts.keys()):
        cnt = arch_counts[name]
        archetype_summary.append(
            {
                "archetype": name,
                "win_rate_pct": (arch_wins.get(name, 0) / cnt * 100.0) if cnt > 0 else 0.0,
                "mean_net_worth": (arch_nw_sums[name] / cnt) if cnt > 0 else 0.0,
            }
        )

    return {
        "meta": {
            "rounds": n_rounds,
            "num_players": n_players,
            "belt_mode": results[0].belt_mode,
            "elapsed_s": elapsed_s,
            "ms_per_round": (elapsed_s / n_rounds) * 1000.0,
        },
        "net_worth": {
            "mean": sum(all_nw) / len(all_nw),
            "median": percentile(all_nw_sorted, 50.0),
            "p10": percentile(all_nw_sorted, 10.0),
            "p25": percentile(all_nw_sorted, 25.0),
            "p75": percentile(all_nw_sorted, 75.0),
            "p90": percentile(all_nw_sorted, 90.0),
            "p95": percentile(all_nw_sorted, 95.0),
            "winner_mean": sum(winner_nw) / len(winner_nw),
            "winner_median": percentile(winner_nw_sorted, 50.0),
            "round_median_mean": sum(median_nw_per_round) / len(median_nw_per_round),
            "top_to_median_mean": sum(top_to_median_ratios) / max(1, len(top_to_median_ratios)),
            "top_to_median_median": percentile(ratios_sorted, 50.0),
            "top_to_bottom_median": percentile(sorted(top_to_bottom_ratios), 50.0),
            "gini_mean": sum(round_ginis) / len(round_ginis),
            "cash_share_pct": (sum(cash_shares) / max(1, len(cash_shares))) * 100.0,
            "mean_cash": sum(all_cash) / len(all_cash),
            "mean_creature_bank_value": sum(all_ped_bv) / len(all_ped_bv),
        },
        "steals": {
            "grabs_per_round": total_grabs / n_rounds,
            "steals_per_round": total_steals / n_rounds,
            "steals_median": percentile(steals_sorted, 50.0),
            "steals_p90": percentile(steals_sorted, 90.0),
            "tags_per_round": total_tags / n_rounds,
            "tag_rate_pct": (total_tags / total_grabs * 100.0) if total_grabs > 0 else 0.0,
            "steal_success_rate_pct": (
                (total_steals / total_grabs * 100.0) if total_grabs > 0 else 0.0
            ),
            "rounds_with_steal_pct": rounds_with_steal / n_rounds * 100.0,
            "winner_had_steal_pct": winner_had_steal / n_rounds * 100.0,
            "mean_stolen_bank_value_per_round": sum(stolen_bv_list) / n_rounds,
            "mean_value_per_steal": (
                sum(stolen_bv_list) / total_steals if total_steals > 0 else 0.0
            ),
        },
        "first_raid": {
            "rounds_with_raid_pct": len(first_raids) / n_rounds * 100.0,
            "mean_s": sum(first_raids) / len(first_raids) if first_raids else None,
            "median_s": percentile(first_raids_sorted, 50.0) if first_raids_sorted else None,
            "p90_s": percentile(first_raids_sorted, 90.0) if first_raids_sorted else None,
            "under_60s_pct": raids_under_60 / n_rounds * 100.0,
            "under_90s_pct": raids_under_90 / n_rounds * 100.0,
            "first_steal_mean_s": (
                sum(first_steals) / len(first_steals) if first_steals else None
            ),
            "first_steal_median_s": (
                percentile(first_steals_sorted, 50.0) if first_steals_sorted else None
            ),
        },
        "legendary": {
            "spawned_per_round": leg_spawned / n_rounds,
            "bought_per_round": leg_bought / n_rounds,
            "expired_per_round": leg_expired / n_rounds,
            "buy_rate_pct": (leg_bought / leg_spawned * 100.0) if leg_spawned > 0 else 0.0,
            "expiry_rate_pct": (leg_expired / leg_spawned * 100.0) if leg_spawned > 0 else 0.0,
            "stolen_per_round": leg_stolen / n_rounds,
            "rounds_with_bought_pct": rounds_with_leg_bought / n_rounds * 100.0,
            "owner_win_rate_pct": (
                (leg_owner_wins / leg_owner_players * 100.0) if leg_owner_players > 0 else 0.0
            ),
            "owner_mean_nw": (
                (leg_owner_nw_sum / leg_owner_players) if leg_owner_players > 0 else 0.0
            ),
            "non_owner_mean_nw": (
                (non_leg_owner_nw_sum / non_leg_owner_players) if non_leg_owner_players > 0 else 0.0
            ),
            "owner_nw_multiplier": (
                (leg_owner_nw_sum / leg_owner_players)
                / (non_leg_owner_nw_sum / non_leg_owner_players)
                if (leg_owner_players > 0 and non_leg_owner_players > 0 and non_leg_owner_nw_sum > 0)
                else 0.0
            ),
        },
        "rainbow": {
            "owner_players": rb_owner_players,
            "owner_win_rate_pct": (
                (rb_owner_wins / rb_owner_players * 100.0) if rb_owner_players > 0 else 0.0
            ),
            "owner_mean_nw": (
                (rb_owner_nw_sum / rb_owner_players) if rb_owner_players > 0 else 0.0
            ),
            "non_owner_mean_nw": (
                (non_rb_owner_nw_sum / non_rb_owner_players) if non_rb_owner_players > 0 else 0.0
            ),
            "owner_nw_multiplier": (
                (rb_owner_nw_sum / rb_owner_players)
                / (non_rb_owner_nw_sum / non_rb_owner_players)
                if (rb_owner_players > 0 and non_rb_owner_players > 0 and non_rb_owner_nw_sum > 0)
                else 0.0
            ),
        },
        "locks": {
            "locks_per_player_per_round": total_locks / total_player_rounds,
            "locked_time_s_per_player": total_locked_s / total_player_rounds,
            "lock_uptime_pct": (
                total_locked_s / (total_player_rounds * cfg.round_duration_s) * 100.0
            ),
            "theoretical_max_uptime_pct": (
                cfg.lock_duration_s / (cfg.lock_duration_s + cfg.lock_recharge_s) * 100.0
            ),
            "raids_blocked_per_round": sum(blocked_list) / n_rounds,
        },
        "insurance": {
            "policies_per_round": total_ins_bought / n_rounds,
            "policies_per_player_per_round": total_ins_bought / total_player_rounds,
            "triggers_per_round": total_ins_triggers / n_rounds,
            "trigger_rate_pct": (
                (total_ins_triggers / total_ins_bought * 100.0) if total_ins_bought > 0 else 0.0
            ),
            "premiums_per_round": total_ins_prem / n_rounds,
            "payouts_per_round": total_ins_payouts / n_rounds,
            "loss_ratio": (
                (total_ins_payouts / total_ins_prem) if total_ins_prem > 0 else 0.0
            ),
            "net_ev_per_policy": (
                ((total_ins_payouts - total_ins_prem) / total_ins_bought)
                if total_ins_bought > 0
                else 0.0
            ),
            "mean_insured_bank_value": (
                (total_ins_bv_sum / total_ins_bought) if total_ins_bought > 0 else 0.0
            ),
        },
        "conveyor": {
            "rarities": rarity_summary,
            "mutations": mutation_summary,
        },
        "fairness": {
            "by_base_slot": base_slot_summary,
            "by_archetype": archetype_summary,
        },
        "curves": {
            "time_s": [30 * i for i in range(curve_len)],
            "mean_net_worth": [v / n_rounds for v in nw_curve_sum],
            "mean_cash": [v / n_rounds for v in cash_curve_sum],
            "mean_pedestals": [v / n_rounds for v in ped_curve_sum],
            "cumulative_steals": [v / n_rounds for v in steal_curve_sum],
        },
    }
