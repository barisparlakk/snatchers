"""Publication-quality PNG chart generator for Snatchers economy simulation reports."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from sim.engine import RoundResult

# Distinct, accessible palette (high contrast, colorblind-friendly)
COLOR_BASE = "#D95F02"  # Burnt orange (baseline)
COLOR_PROP = "#1B7F79"  # Deep teal (proposed)
COLOR_ACCENT = "#4E5D94"  # Slate indigo
COLOR_MUTED = "#7A828E"
COLOR_WARN = "#C0392B"
COLOR_BG = "#FAFBFC"


def _apply_style() -> None:
    plt.rcParams.update(
        {
            "figure.facecolor": "white",
            "axes.facecolor": COLOR_BG,
            "axes.edgecolor": "#CFD6DF",
            "axes.grid": True,
            "grid.color": "#E2E8F0",
            "grid.linestyle": "--",
            "grid.linewidth": 0.7,
            "font.size": 10,
            "axes.titlesize": 11.5,
            "axes.titleweight": "bold",
            "axes.labelsize": 10,
            "legend.frameon": True,
            "legend.facecolor": "white",
            "legend.edgecolor": "#CFD6DF",
        }
    )


def generate_all_charts(
    base_summary: dict[str, Any],
    base_results: list[RoundResult],
    prop_summary: dict[str, Any],
    prop_results: list[RoundResult],
    out_dir: Path,
) -> list[Path]:
    """Render all 6 comparison PNG charts under `out_dir`."""
    _apply_style()
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []

    written.append(
        _chart_net_worth(base_summary, base_results, prop_summary, prop_results, out_dir / "net_worth_distribution.png")
    )
    written.append(
        _chart_economy_curves(base_summary, prop_summary, out_dir / "economy_curves.png")
    )
    written.append(
        _chart_steals_and_first_raid(
            base_summary, base_results, prop_summary, prop_results, out_dir / "steals_and_first_raid.png"
        )
    )
    written.append(
        _chart_legendary_and_mutations(base_summary, prop_summary, out_dir / "legendary_and_mutations.png")
    )
    written.append(
        _chart_locks_and_insurance(base_summary, prop_summary, out_dir / "locks_and_insurance.png")
    )
    written.append(
        _chart_fairness(base_summary, prop_summary, out_dir / "base_slot_and_archetype_fairness.png")
    )
    return written


def _chart_net_worth(
    base_s: dict[str, Any],
    base_r: list[RoundResult],
    prop_s: dict[str, Any],
    prop_r: list[RoundResult],
    path: Path,
) -> Path:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.5, 4.8), dpi=160)

    base_nw = np.array([p.net_worth for r in base_r for p in r.players])
    prop_nw = np.array([p.net_worth for r in prop_r for p in r.players])
    bins = np.logspace(np.log10(max(100.0, min(base_nw.min(), prop_nw.min()))), np.log10(max(base_nw.max(), prop_nw.max())), 40)

    ax1.hist(base_nw, bins=bins, alpha=0.55, color=COLOR_BASE, density=True, label=f"Baseline (med={base_s['net_worth']['median']:,.0f}, Gini={base_s['net_worth']['gini_mean']:.3f})")
    ax1.hist(prop_nw, bins=bins, alpha=0.60, color=COLOR_PROP, density=True, label=f"Proposed (med={prop_s['net_worth']['median']:,.0f}, Gini={prop_s['net_worth']['gini_mean']:.3f})")
    ax1.set_xscale("log")
    ax1.set_xlabel("Final Player Net Worth (log scale)")
    ax1.set_ylabel("Probability Density")
    ax1.set_title("Final Net Worth Distribution (All Players)")
    ax1.legend(fontsize=8.5)

    # Panel 2: Spread & Composition comparison
    metrics = ["Top / Median\nRatio", "Gini × 10", "Creature Share\nof NW (% ÷ 10)"]
    b_vals = [
        base_s["net_worth"]["top_to_median_median"],
        base_s["net_worth"]["gini_mean"] * 10.0,
        (100.0 - base_s["net_worth"]["cash_share_pct"]) / 10.0,
    ]
    p_vals = [
        prop_s["net_worth"]["top_to_median_median"],
        prop_s["net_worth"]["gini_mean"] * 10.0,
        (100.0 - prop_s["net_worth"]["cash_share_pct"]) / 10.0,
    ]
    x = np.arange(len(metrics))
    w = 0.35
    bars1 = ax2.bar(x - w / 2, b_vals, w, color=COLOR_BASE, label="Baseline")
    bars2 = ax2.bar(x + w / 2, p_vals, w, color=COLOR_PROP, label="Proposed")
    ax2.set_xticks(x)
    ax2.set_xticklabels(metrics)
    ax2.set_title("Net Worth Spread & Asset Share")
    ax2.legend(fontsize=9)

    labels_b = [
        f"{base_s['net_worth']['top_to_median_median']:.2f}x",
        f"{base_s['net_worth']['gini_mean']:.3f}",
        f"{100.0 - base_s['net_worth']['cash_share_pct']:.1f}%",
    ]
    labels_p = [
        f"{prop_s['net_worth']['top_to_median_median']:.2f}x",
        f"{prop_s['net_worth']['gini_mean']:.3f}",
        f"{100.0 - prop_s['net_worth']['cash_share_pct']:.1f}%",
    ]
    for bar, txt in zip(bars1, labels_b):
        ax2.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 0.12, txt, ha="center", va="bottom", fontsize=8.5, fontweight="bold", color=COLOR_BASE)
    for bar, txt in zip(bars2, labels_p):
        ax2.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 0.12, txt, ha="center", va="bottom", fontsize=8.5, fontweight="bold", color=COLOR_PROP)
    ax2.set_ylim(0, max(max(b_vals), max(p_vals)) * 1.2)

    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def _chart_economy_curves(base_s: dict[str, Any], prop_s: dict[str, Any], path: Path) -> Path:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.5, 4.6), dpi=160)
    t = base_s["curves"]["time_s"]

    ax1.plot(t, base_s["curves"]["mean_net_worth"], color=COLOR_BASE, lw=2.3, marker="o", ms=4, label="Baseline Net Worth")
    ax1.plot(t, base_s["curves"]["mean_cash"], color=COLOR_BASE, lw=1.6, ls="--", alpha=0.8, label="Baseline Cash")
    ax1.plot(t, prop_s["curves"]["mean_net_worth"], color=COLOR_PROP, lw=2.3, marker="s", ms=4, label="Proposed Net Worth")
    ax1.plot(t, prop_s["curves"]["mean_cash"], color=COLOR_PROP, lw=1.6, ls="--", alpha=0.8, label="Proposed Cash")
    ax1.set_xlabel("Round Time (s)")
    ax1.set_ylabel("Mean Value per Player")
    ax1.set_title("Net Worth & Cash Trajectory (5-Min Round)")
    ax1.legend(fontsize=8.5)

    ax2.plot(t, base_s["curves"]["cumulative_steals"], color=COLOR_BASE, lw=2.3, marker="o", ms=4, label="Baseline Cum. Steals")
    ax2.plot(t, prop_s["curves"]["cumulative_steals"], color=COLOR_PROP, lw=2.3, marker="s", ms=4, label="Proposed Cum. Steals")
    ax2.set_xlabel("Round Time (s)")
    ax2.set_ylabel("Cumulative Completed Steals / Round")
    ax2.set_title("Raiding Tempo & Pedestal Fill Over Round")

    ax2b = ax2.twinx()
    ax2b.plot(t, base_s["curves"]["mean_pedestals"], color=COLOR_BASE, lw=1.4, ls=":", alpha=0.85, label="Baseline Pedestals")
    ax2b.plot(t, prop_s["curves"]["mean_pedestals"], color=COLOR_PROP, lw=1.4, ls=":", alpha=0.85, label="Proposed Pedestals")
    ax2b.set_ylabel("Mean Occupied Pedestals (of 6)", color=COLOR_MUTED)
    ax2b.set_ylim(0, 6.5)
    ax2b.grid(False)

    h1, l1 = ax2.get_legend_handles_labels()
    h2, l2 = ax2b.get_legend_handles_labels()
    ax2.legend(h1 + h2, l1 + l2, loc="upper left", fontsize=8.2)

    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def _chart_steals_and_first_raid(
    base_s: dict[str, Any],
    base_r: list[RoundResult],
    prop_s: dict[str, Any],
    prop_r: list[RoundResult],
    path: Path,
) -> Path:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.5, 4.6), dpi=160)

    b_steals = [r.total_steals for r in base_r]
    p_steals = [r.total_steals for r in prop_r]
    max_st = max(max(b_steals), max(p_steals), 18)
    bins = np.arange(0, min(max_st, 30) + 2) - 0.5

    ax1.hist(b_steals, bins=bins, alpha=0.55, color=COLOR_BASE, density=True, label=f"Baseline (mean={base_s['steals']['steals_per_round']:.2f}, tag={base_s['steals']['tag_rate_pct']:.1f}%)")
    ax1.hist(p_steals, bins=bins, alpha=0.60, color=COLOR_PROP, density=True, label=f"Proposed (mean={prop_s['steals']['steals_per_round']:.2f}, tag={prop_s['steals']['tag_rate_pct']:.1f}%)")
    ax1.set_xlabel("Completed Steals per Round (6 Players)")
    ax1.set_ylabel("Share of Rounds")
    ax1.set_title("Completed Steals per Round")
    ax1.legend(fontsize=8.5)

    b_fr = [r.first_raid_time_s for r in base_r if r.first_raid_time_s is not None]
    p_fr = [r.first_raid_time_s for r in prop_r if r.first_raid_time_s is not None]
    fr_bins = np.linspace(0, 140, 29)
    ax2.hist(b_fr, bins=fr_bins, alpha=0.52, color=COLOR_BASE, density=True, label=f"Baseline (med={base_s['first_raid']['median_s']:.1f}s, ≤90s={base_s['first_raid']['under_90s_pct']:.1f}%)")
    ax2.hist(p_fr, bins=fr_bins, alpha=0.58, color=COLOR_PROP, density=True, label=f"Proposed (med={prop_s['first_raid']['median_s']:.1f}s, ≤90s={prop_s['first_raid']['under_90s_pct']:.1f}%)")
    ax2.axvline(90.0, color=COLOR_WARN, ls="--", lw=1.6, label="90s Bot Guarantee Target")
    ax2.set_xlabel("Time to First Grab in Round (s)")
    ax2.set_ylabel("Density")
    ax2.set_title("Time to First Raid Distribution")
    ax2.legend(fontsize=8.3)

    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def _chart_legendary_and_mutations(
    base_s: dict[str, Any], prop_s: dict[str, Any], path: Path
) -> Path:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.5, 4.6), dpi=160)

    rar_names = [r["name"] for r in base_s["conveyor"]["rarities"]]
    b_buy = [r["buy_rate_pct"] for r in base_s["conveyor"]["rarities"]]
    p_buy = [r["buy_rate_pct"] for r in prop_s["conveyor"]["rarities"]]
    x = np.arange(len(rar_names))
    w = 0.35

    bars1 = ax1.bar(x - w / 2, b_buy, w, color=COLOR_BASE, label="Baseline Buy Rate %")
    bars2 = ax1.bar(x + w / 2, p_buy, w, color=COLOR_PROP, label="Proposed Buy Rate %")
    ax1.set_xticks(x)
    ax1.set_xticklabels(rar_names)
    ax1.set_ylabel("Conveyor Buy Rate (%)")
    ax1.set_ylim(0, 108)
    ax1.set_title("Conveyor Buy Rate by Rarity")
    ax1.legend(fontsize=8.5)
    for b in bars1:
        ax1.text(b.get_x() + b.get_width() / 2, b.get_height() + 1.5, f"{b.get_height():.1f}%", ha="center", va="bottom", fontsize=8, color=COLOR_BASE, fontweight="bold")
    for b in bars2:
        ax1.text(b.get_x() + b.get_width() / 2, b.get_height() + 1.5, f"{b.get_height():.1f}%", ha="center", va="bottom", fontsize=8, color=COLOR_PROP, fontweight="bold")

    cats = ["Legendary\nOwner Win %", "Rainbow\nOwner Win %", "Legendary\nNW Multiplier (×10)", "Legendary\nSteals / Rd (×10)"]
    b_imp = [
        base_s["legendary"]["owner_win_rate_pct"],
        base_s["rainbow"]["owner_win_rate_pct"],
        base_s["legendary"]["owner_nw_multiplier"] * 10.0,
        base_s["legendary"]["stolen_per_round"] * 10.0,
    ]
    p_imp = [
        prop_s["legendary"]["owner_win_rate_pct"],
        prop_s["rainbow"]["owner_win_rate_pct"],
        prop_s["legendary"]["owner_nw_multiplier"] * 10.0,
        prop_s["legendary"]["stolen_per_round"] * 10.0,
    ]
    x2 = np.arange(len(cats))
    bars3 = ax2.bar(x2 - w / 2, b_imp, w, color=COLOR_BASE, label="Baseline")
    bars4 = ax2.bar(x2 + w / 2, p_imp, w, color=COLOR_PROP, label="Proposed")
    ax2.axhline(100.0 / base_s["meta"]["num_players"], color=COLOR_MUTED, ls="--", lw=1.2, label="Fair Win Rate (16.7%)")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(cats, fontsize=8.8)
    ax2.set_title("Legendary & Rainbow Snowball vs Contestability")
    ax2.legend(fontsize=8.2)
    b_lbl = [f"{base_s['legendary']['owner_win_rate_pct']:.1f}%", f"{base_s['rainbow']['owner_win_rate_pct']:.1f}%", f"{base_s['legendary']['owner_nw_multiplier']:.2f}x", f"{base_s['legendary']['stolen_per_round']:.2f}/rd"]
    p_lbl = [f"{prop_s['legendary']['owner_win_rate_pct']:.1f}%", f"{prop_s['rainbow']['owner_win_rate_pct']:.1f}%", f"{prop_s['legendary']['owner_nw_multiplier']:.2f}x", f"{prop_s['legendary']['stolen_per_round']:.2f}/rd"]
    for bar, txt in zip(bars3, b_lbl):
        ax2.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 1.2, txt, ha="center", va="bottom", fontsize=8, color=COLOR_BASE, fontweight="bold")
    for bar, txt in zip(bars4, p_lbl):
        ax2.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 1.2, txt, ha="center", va="bottom", fontsize=8, color=COLOR_PROP, fontweight="bold")
    ax2.set_ylim(0, max(max(b_imp), max(p_imp)) * 1.18)

    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def _chart_locks_and_insurance(
    base_s: dict[str, Any], prop_s: dict[str, Any], path: Path
) -> Path:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.5, 4.6), dpi=160)

    lk_cats = ["Actual Lock\nUptime (%)", "Theoretical\nMax Cap (%)", "Locks / Player\n(×10)"]
    b_lk = [
        base_s["locks"]["lock_uptime_pct"],
        base_s["locks"]["theoretical_max_uptime_pct"],
        base_s["locks"]["locks_per_player_per_round"] * 10.0,
    ]
    p_lk = [
        prop_s["locks"]["lock_uptime_pct"],
        prop_s["locks"]["theoretical_max_uptime_pct"],
        prop_s["locks"]["locks_per_player_per_round"] * 10.0,
    ]
    x = np.arange(len(lk_cats))
    w = 0.35
    b1 = ax1.bar(x - w / 2, b_lk, w, color=COLOR_BASE, label="Baseline (45s / 60s)")
    b2 = ax1.bar(x + w / 2, p_lk, w, color=COLOR_PROP, label="Proposed (30s / 70s)")
    ax1.set_xticks(x)
    ax1.set_xticklabels(lk_cats)
    ax1.set_title("Door Lock Uptime & Tactical Cycle")
    ax1.legend(fontsize=8.5)
    for bar, txt in zip(b1, [f"{base_s['locks']['lock_uptime_pct']:.1f}%", f"{base_s['locks']['theoretical_max_uptime_pct']:.1f}%", f"{base_s['locks']['locks_per_player_per_round']:.2f}"]):
        ax1.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 0.8, txt, ha="center", va="bottom", fontsize=8.5, color=COLOR_BASE, fontweight="bold")
    for bar, txt in zip(b2, [f"{prop_s['locks']['lock_uptime_pct']:.1f}%", f"{prop_s['locks']['theoretical_max_uptime_pct']:.1f}%", f"{prop_s['locks']['locks_per_player_per_round']:.2f}"]):
        ax1.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 0.8, txt, ha="center", va="bottom", fontsize=8.5, color=COLOR_PROP, fontweight="bold")
    ax1.set_ylim(0, 52)

    # Panel 2: Insurance Loss Ratio & Trigger Rate
    ins_cats = ["Loss Ratio\n(Payouts / Premiums)", "Trigger Rate\n(% ÷ 10)", "Triggers / Rd\n(÷ 10)"]
    b_ins = [
        base_s["insurance"]["loss_ratio"],
        base_s["insurance"]["trigger_rate_pct"] / 10.0,
        base_s["insurance"]["triggers_per_round"] / 10.0,
    ]
    p_ins = [
        prop_s["insurance"]["loss_ratio"],
        prop_s["insurance"]["trigger_rate_pct"] / 10.0,
        prop_s["insurance"]["triggers_per_round"] / 10.0,
    ]
    x2 = np.arange(len(ins_cats))
    b3 = ax2.bar(x2 - w / 2, b_ins, w, color=COLOR_BASE, label=f"Baseline (cost=50, 60s, 100%)")
    b4 = ax2.bar(x2 + w / 2, p_ins, w, color=COLOR_PROP, label=f"Proposed (cost=70, 75s, 80%)")
    ax2.axhline(1.0, color=COLOR_WARN, ls="--", lw=1.3, label="Actuarial Break-Even (1.0)")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(ins_cats)
    ax2.set_title("Insurance Value & Actuarial Balance")
    ax2.legend(fontsize=8.2)
    for bar, txt in zip(b3, [f"{base_s['insurance']['loss_ratio']:.2f}", f"{base_s['insurance']['trigger_rate_pct']:.1f}%", f"{base_s['insurance']['triggers_per_round']:.2f}/rd"]):
        ax2.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 0.03, txt, ha="center", va="bottom", fontsize=8.5, color=COLOR_BASE, fontweight="bold")
    for bar, txt in zip(b4, [f"{prop_s['insurance']['loss_ratio']:.2f}", f"{prop_s['insurance']['trigger_rate_pct']:.1f}%", f"{prop_s['insurance']['triggers_per_round']:.2f}/rd"]):
        ax2.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + 0.03, txt, ha="center", va="bottom", fontsize=8.5, color=COLOR_PROP, fontweight="bold")
    ax2.set_ylim(0, max(max(b_ins), max(p_ins), 1.15) * 1.25)

    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def _chart_fairness(base_s: dict[str, Any], prop_s: dict[str, Any], path: Path) -> Path:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.5, 4.6), dpi=160)

    fair = 100.0 / base_s["meta"]["num_players"]
    b_slots = [f"Base {b['base_idx']}\n({'L' if b['base_idx'] in (0,3) else ('M' if b['base_idx'] in (1,4) else 'R')}-{'T' if b['base_idx']<3 else 'B'})" for b in base_s["fairness"]["by_base_slot"]]
    b_win = [b["win_rate_pct"] for b in base_s["fairness"]["by_base_slot"]]
    p_win = [b["win_rate_pct"] for b in prop_s["fairness"]["by_base_slot"]]
    x = np.arange(len(b_slots))
    w = 0.35

    ax1.bar(x - w / 2, b_win, w, color=COLOR_BASE, label="Baseline")
    ax1.bar(x + w / 2, p_win, w, color=COLOR_PROP, label="Proposed")
    ax1.axhline(fair, color=COLOR_MUTED, ls="--", lw=1.3, label=f"Fair Share ({fair:.1f}%)")
    ax1.set_xticks(x)
    ax1.set_xticklabels(b_slots, fontsize=8.5)
    ax1.set_ylabel("Win Rate (%)")
    ax1.set_title("Win Rate by Arena Base Slot (Left→Right Belt Effect)")
    ax1.legend(fontsize=8.5)

    archs = [a["archetype"].replace("_", "\n") for a in base_s["fairness"]["by_archetype"]]
    ab_win = [a["win_rate_pct"] for a in base_s["fairness"]["by_archetype"]]
    ap_win = [a["win_rate_pct"] for a in prop_s["fairness"]["by_archetype"]]
    x2 = np.arange(len(archs))
    ax2.bar(x2 - w / 2, ab_win, w, color=COLOR_BASE, label="Baseline")
    ax2.bar(x2 + w / 2, ap_win, w, color=COLOR_PROP, label="Proposed")
    ax2.axhline(fair, color=COLOR_MUTED, ls="--", lw=1.3, label=f"Fair Share ({fair:.1f}%)")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(archs, fontsize=8.5)
    ax2.set_ylabel("Win Rate (%)")
    ax2.set_title("Win Rate by Agent Archetype")
    ax2.legend(fontsize=8.5)

    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def generate_belt_modes_chart(
    mode_summaries: dict[str, dict[str, Any]], path: Path
) -> Path:
    """Render a 3-panel comparison chart of belt direction modes across base slots."""
    _apply_style()
    path.parent.mkdir(parents=True, exist_ok=True)

    modes = [m for m in ("ltr", "alternating", "center") if m in mode_summaries]
    labels = {
        "ltr": "ltr (current)",
        "alternating": "alternating",
        "center": "center",
    }
    colors = {
        "ltr": COLOR_BASE,
        "alternating": COLOR_ACCENT,
        "center": COLOR_PROP,
    }

    first_s = mode_summaries[modes[0]]
    n_players = first_s["meta"]["num_players"]
    fair = 100.0 / n_players
    slot_labels = [
        f"Base {b['base_idx']}\n({'L' if b['base_idx'] in (0, 3) else ('M' if b['base_idx'] in (1, 4) else 'R')}-{'T' if b['base_idx'] < 3 else 'B'})"
        for b in first_s["fairness"]["by_base_slot"]
    ]
    x = np.arange(len(slot_labels))
    w = 0.26
    offsets = np.linspace(-w * (len(modes) - 1) / 2.0, w * (len(modes) - 1) / 2.0, len(modes))

    fig, (ax1, ax2, ax3) = plt.subplots(1, 3, figsize=(16.0, 4.9), dpi=160)

    # Panel 1: Win rate (%) by base slot
    max_win = 0.0
    for mode, off in zip(modes, offsets):
        vals = [b["win_rate_pct"] for b in mode_summaries[mode]["fairness"]["by_base_slot"]]
        max_win = max(max_win, max(vals))
        bars = ax1.bar(x + off, vals, w, color=colors[mode], label=labels[mode])
        for bar in bars:
            h = bar.get_height()
            ax1.text(
                bar.get_x() + bar.get_width() / 2.0,
                h + 0.8,
                f"{h:.1f}%",
                ha="center",
                va="bottom",
                fontsize=7.2,
                fontweight="bold",
                color=colors[mode],
                rotation=90,
            )
    ax1.axhline(fair, color=COLOR_MUTED, ls="--", lw=1.3, label=f"Fair Share ({fair:.1f}%)")
    ax1.set_xticks(x)
    ax1.set_xticklabels(slot_labels, fontsize=8.5)
    ax1.set_ylabel("Win Rate (%)")
    ax1.set_ylim(0, max_win * 1.28)
    ax1.set_title("Win Rate by Base Slot")
    ax1.legend(fontsize=8.2, loc="upper right")

    # Panel 2: Mean Net Worth by base slot
    max_nw = 0.0
    for mode, off in zip(modes, offsets):
        vals = [b["mean_net_worth"] for b in mode_summaries[mode]["fairness"]["by_base_slot"]]
        max_nw = max(max_nw, max(vals))
        ax2.bar(x + off, vals, w, color=colors[mode], label=labels[mode])
    ax2.set_xticks(x)
    ax2.set_xticklabels(slot_labels, fontsize=8.5)
    ax2.set_ylabel("Mean Final Net Worth")
    ax2.set_ylim(0, max_nw * 1.18)
    ax2.set_title("Mean Net Worth by Base Slot")
    ax2.legend(fontsize=8.2, loc="upper right")

    # Panel 3: Incoming steals (stolen_from / round) by base slot
    max_sf = 0.0
    for mode, off in zip(modes, offsets):
        vals = [
            b["stolen_from_per_round"] for b in mode_summaries[mode]["fairness"]["by_base_slot"]
        ]
        max_sf = max(max_sf, max(vals))
        bars = ax3.bar(x + off, vals, w, color=colors[mode], label=labels[mode])
        for bar in bars:
            h = bar.get_height()
            ax3.text(
                bar.get_x() + bar.get_width() / 2.0,
                h + 0.06,
                f"{h:.2f}",
                ha="center",
                va="bottom",
                fontsize=7.2,
                fontweight="bold",
                color=colors[mode],
                rotation=90,
            )
    ax3.set_xticks(x)
    ax3.set_xticklabels(slot_labels, fontsize=8.5)
    ax3.set_ylabel("Times Stolen From / Round")
    ax3.set_ylim(0, max_sf * 1.28)
    ax3.set_title("Incoming Steals (Raid Crossfire) by Base Slot")
    ax3.legend(fontsize=8.2, loc="upper right")

    fig.suptitle(
        "Conveyor Belt Direction Modes — Seat Fairness Comparison (5,000 Rounds, Seed 42)",
        fontsize=12.5,
        fontweight="bold",
        y=0.99,
    )
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    fig.savefig(path)
    plt.close(fig)
    return path
