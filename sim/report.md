# Snatchers Economy Simulation Report (B-13)

Monte-Carlo economy analysis and parameter tuning proposal for **Snatchers**, reading directly from the contract files [`packages/shared/game-config.json`](../packages/shared/game-config.json) and [`packages/shared/map/arena.json`](../packages/shared/map/arena.json) without copied constants.

> **Contract note:** `packages/shared/game-config.json` is untouched. All proposed parameter changes are written to [`sim/proposed-game-config.json`](./proposed-game-config.json) and validated against [`packages/shared/game-config.schema.json`](../packages/shared/game-config.schema.json) and the semantic invariants in [`packages/shared/codegen/validate.ts`](../packages/shared/codegen/validate.ts).

> **Status (B-28):** the proposed config has since been shipped, so `game-config.json` now holds the "Proposed" values and the commands below give the "Proposed" column. "Baseline" is the config before the tuning (`git show 949f83d:packages/shared/game-config.json`). Sections 2 to 5 use a belt that starts at the left end, while the game's belt starts in the middle. [`balance-pass.md`](./balance-pass.md) has numbers with the live settings and a comparison with live rounds. All positions, distances and results here are for the map before the corner bases moved 3 tiles outward, see section 7 there.

---

## 1. Reproducibility & Runtime

Setup and test commands (Python 3.14, venv at `sim/.venv`):

```bash
# Run unit tests (contract schema, map geometry, economy formulas, locks, tags, insurance, determinism)
sim/.venv/bin/python -m unittest discover -s sim -p "test_*.py" -v

# Single-config 5,000-round benchmark (baseline)
sim/.venv/bin/python sim/run.py --rounds 5000 --seed 42

# Full 5,000-round Baseline vs Proposed comparison + chart regeneration
sim/.venv/bin/python sim/run.py --rounds 5000 --seed 42 \
  --config packages/shared/game-config.json \
  --compare sim/proposed-game-config.json \
  --charts-dir sim/charts
```

- **Measured wall-clock time (Mac, 8 cores, deterministic per-round seeds):**
  - `sim/run.py --rounds 5000 --seed 42` (baseline): **51.88 s** (`10.38 ms/round`) — well under the 2-minute budget.
  - `sim/run.py --rounds 5000 --seed 42 --config sim/proposed-game-config.json`: **65.65 s** (`13.13 ms/round`).
- **Determinism:** Every round uses an independent derived seed (`seed * 1_000_003 + round_idx`). Single-worker (`--workers 1`) and multi-worker (`--workers 8`) runs produce bit-for-bit identical statistics (verified in `sim/test_sim.py`).

---

## 2. Executive Summary (5,000 Rounds, 6 Players, `--seed 42`)

| Metric | Baseline (`game-config.json`) | Proposed (`proposed-game-config.json`) | Delta / Effect |
|---|---:|---:|---|
| **Net worth — median** | 4,100 | 3,889 | Comparable scale |
| **Net worth — p10 → p90** | 1,014 → 20,917 | **1,948 → 8,037** | Much tighter tail spread |
| **Net worth — winner mean** | 26,434 | **8,723** | Eliminates 3× late-round blowouts |
| **Gini coefficient (mean)** | 0.494 | **0.251** | **−49.2% inequality** |
| **Top / Median ratio (median)** | 5.41× | **1.99×** | **−63.2% runaway spread** |
| **Top / Bottom ratio (median)** | 20.72× | **3.81×** | **−81.6% worst-to-first gap** |
| **Creature share of net worth** | 12.1% (87.9% cash) | **20.7%** (79.3% cash) | **+71% creature asset weight** |
| **Grabs / round** | 37.70 | **46.20** | More active raiding |
| **Completed steals / round** | 3.93 | **12.18** | **3.1× more steals (~2.0 / player)** |
| **Tag rate (tags / grabs)** | 88.7% | **72.7%** | Defense still wins ~3/4, raids viable |
| **Rounds with ≥ 1 steal** | 93.4% | **100.0%** | Guaranteed raid drama every match |
| **Winners with ≥ 1 steal** | 30.7% | **86.7%** | Stealing is decisive for winning |
| **Time to first raid (mean / med / p90)** | 38.2 s / 27.5 s / 74.5 s | **49.2 s / 51.0 s / 63.5 s** | Tighter window; **100.0% ≤ 90 s** |
| **First raid ≤ 60 s / ≤ 90 s** | 74.4% / 98.7% | **82.1% / 100.0%** | Clears the 90 s bot target every round |
| **Time to first completed steal (med)** | 157.0 s | **78.5 s** | First successful heist happens 2× earlier |
| **Legendary spawned / bought %** | 2.25 / rd · 51.4% | **3.02 / rd · 56.2%** | More Legendaries affordable & contested |
| **Legendary stolen / round** | 0.11 | **1.05** | **9.5× more Legendary heists (~1 / round)** |
| **Legendary owner win rate (NW mult)** | 57.6% (3.57×) | **30.4% (1.41×)** | Exciting centerpiece without autowin |
| **Rainbow owner win rate (NW mult)** | 46.7% (2.89×) | **33.1% (1.51×)** | Strong lucky bonus without breaking match |
| **Door locks / player / round** | 2.28 | **2.85** | More frequent tactical lock decisions |
| **Lock uptime (theoretical cap)** | 32.7% (42.9%) | **27.9% (30.0%)** | Less passive invulnerability |
| **Raids blocked by lock / round** | 0.51 | **1.24** | Locks visibly deflect incoming raids |
| **Insurance policies / triggers / rd** | 29.33 / 1.53 (5.2%) | **29.55 / 6.70 (22.7%)** | Meaningful active risk protection |
| **Insurance loss ratio / net EV** | 0.33 (−33.6 EV) | **0.97 (−2.4 EV)** | Near-fair actuarial hedge (3% edge) |

---

## 3. Diagnostic Analysis & Charts

### 3.1 Net Worth Spread & Cash Inflation

In the baseline config, every species has a **20–22.7 s payback period** (`basePrice / baseIncomePerSec`). Over a 300 s round, a creature pays back ~15× its purchase price in cash, while bank value is only 50% of buy price. Combined with 25× Legendary and 10× Rainbow multipliers, early income snowballs exponentially: **87.9% of final net worth is unspent round-only cash**, the median winner finishes **5.41×** ahead of the room median (`Gini = 0.494`), and creatures account for only **12.1%** of the leaderboard.

Scaling `species[].baseIncomePerSec` by `0.6×` (stretching payback from ~20 s to ~33 s), raising `bankValueRatePct` from `50%` to `70%`, and compressing top-end rarity/mutation multipliers cuts `Gini` nearly in half (**0.494 → 0.251**), shrinks `top/median` from **5.41× → 1.99×**, and lifts creature asset share from **12.1% → 20.7%**.

![Net worth distribution and spread](charts/net_worth_distribution.png)

![Economy curves over the 5-minute round](charts/economy_curves.png)

### 3.2 Stealing Tempo, Tag Rate & Time to First Raid

Using real distances from `packages/shared/map/arena.json`:
- Adjacent bases on the same row (e.g. Base 0 → Base 1) are **640 px door-to-door** (~760 px pedestal-to-door).
- Across-plaza bases (Base 0 → Base 3) are **736 px door-to-door** (~856 px pedestal-to-door).
- Diagonal bases (Base 0 → Base 5) are **1,398 px door-to-door**.

At baseline `carryingSpeedRatio = 0.60` (`120 px/s` vs `200 px/s` base speed), even the shortest adjacent-base steal takes **6.33 s**. In `5.7 s` (after a `0.6 s` alert reaction), an alerted owner running at `200 px/s` covers **1,140 px**, intercepting thieves from almost anywhere on the map unless the owner is busy carrying. Consequently, baseline games suffer an **88.7% tag rate** with only **3.93 completed steals/round** (median first completed steal at **157 s**), and only **30.7%** of winners ever complete a steal.

Raising `carryingSpeedRatio` from `0.60` → **`0.75`** (`150 px/s`) reduces adjacent-base carry time to **5.07 s** and cuts the chaser speed advantage from `80 px/s` to `50 px/s`. Defenders still win **72.7%** of chases when positioned near home or mid-belt, while thieves can genuinely escape when catching an owner out of position: completed steals rise to **12.18 / round** (100% of rounds have steals), median first completed steal drops to **78.5 s**, and **86.7%** of round winners complete at least one steal. First grab occurs at a median of **51.0 s** with **100.0% ≤ 90 s** (`bots.firstHumanRaidWithinMs`).

![Steals per round and time to first raid](charts/steals_and_first_raid.png)

### 3.3 Legendary & Mutation Impact

In the baseline config, Legendaries (`25×` price & income) suffer a two-sided failure:
1. **High expiry:** **44.9%** of spawned Legendaries fall off the belt unbought because mid/high-tier Legendaries cost `2,000–15,000` cash in the early/mid round.
2. **Runaway autowin:** When someone does buy a Legendary (or rolls a `10×` Rainbow mutation at `1×` buy price), they average **3.57×** (Legendary) or **2.89×** (Rainbow) the net worth of other players and win **57.6%** / **46.7%** of matches (vs 16.7% fair baseline), while only **0.11 Legendaries/round** are ever stolen.

Under the proposed rarity (`1× / 2× / 4× / 8×` price; `1× / 2× / 4× / 7×` income) and mutation (`1× / 2× / 3× / 5×` income) tables, plus a faster/longer belt (`3 s` spawn, `15 s` ride, `5` visible items):
- Legendary spawns rise from `2.25` → **`3.02 / round`** and buy rate improves from `51.4%` → **`56.2%`**.
- **1.05 Legendaries are stolen per round** (9.5× more Legendary heists — creating a centerpiece Solana commit almost every match).
- Legendary and Rainbow owners retain a clear, exciting edge (**30.4%** and **33.1%** win rates; **1.41×** and **1.51×** net worth) without deciding the round on a single VRF roll.

| Rarity | Baseline Spawn/rd | Baseline Buy % | Proposed Spawn/rd | Proposed Buy % |
|---|---:|---:|---:|---:|
| Common | 45.00 | 82.7% | 60.11 | 64.0% |
| Rare | 18.79 | 78.1% | 24.89 | 69.4% |
| Epic | 8.96 | 66.7% | 11.98 | 66.9% |
| Legendary | 2.25 | 51.4% | 3.02 | 56.2% |

![Conveyor buy rates and Legendary/Rainbow impact](charts/legendary_and_mutations.png)

### 3.4 Door Locks & Insurance Value

- **Door Locks:** Baseline `45 s` lock + `60 s` recharge gives a `42.9%` max uptime cap (`32.7%` actual) — long passive shields that stall mid-round raiding. Tightening to **`30 s` lock + `70 s` recharge** (`100 s` total cycle, `30.0%` max cap, `27.9%` actual uptime) increases tactical activations (`2.28 → 2.85 / player / round`) and visibly blocks more raids (`0.51 → 1.24 / round`) while keeping bases raidable 72% of the match.
- **Insurance:** At baseline (`cost = 50`, `60 s`, `100%` bank value payout), low steal frequency leaves insurance with a `5.2%` trigger rate and a **0.33 loss ratio** (`−33.6` net EV per policy — a trap for players). Once raiding is healthy (`~12` steals/round), leaving `cost = 50` and `payout = 100%` turns insurance into an inflationary money printer (`loss ratio > 1.7`). Tuning to **`cost = 70`**, **`durationMs = 75000` (75 s)**, and **`payoutBankValuePct = 80%`** yields a **22.7% trigger rate** (`6.70` payouts/round) and a **0.97 loss ratio** (`−2.4` net EV per policy): nearly actuarial break-even with a slim 3% house edge that genuinely cushions high-value pedestals against catastrophic loss.

![Door lock uptime and insurance economics](charts/locks_and_insurance.png)

### 3.5 Player Count Sensitivity (4, 5, and 6 Players, 1,000 Rounds Each)

| Players | Config | Median NW | Winner Mean NW | Gini | Top / Med | Steals / Rd | Tag Rate | First Raid ≤ 90 s | Leg. Stolen / Rd | Ins. Loss Ratio |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **4** | Baseline | 8,700 | 30,259 | 0.389 | 2.63× | 1.72 | 90.7% | 98.1% | 0.07 | 0.20 |
| **4** | Proposed | **5,094** | **10,291** | **0.230** | **1.73×** | **4.86** | **79.3%** | **99.9%** | **0.39** | **0.40** |
| **5** | Baseline | 5,986 | 27,679 | 0.443 | 4.15× | 1.93 | 93.0% | 98.5% | 0.06 | 0.21 |
| **5** | Proposed | **4,420** | **9,140** | **0.234** | **1.86×** | **6.69** | **81.1%** | **100.0%** | **0.58** | **0.62** |
| **6** | Baseline | 4,100 | 26,434 | 0.494 | 5.41× | 3.93 | 88.7% | 98.7% | 0.11 | 0.33 |
| **6** | Proposed | **3,889** | **8,723** | **0.251** | **1.99×** | **12.18** | **72.7%** | **100.0%** | **1.05** | **0.97** |

Across all valid room sizes (4–6 players), the proposed config cuts Gini by **41–49%**, triples steals per round, and raises rounds with at least one steal to **99.5–100%**.

---

## 4. Proposed `game-config.json` Changes (`old → new`)

Every field changed between `packages/shared/game-config.json` and [`sim/proposed-game-config.json`](./proposed-game-config.json). All other fields (`version`, `timing`, `session`, `map`, `stealing`, `bots`, `feedback`, rarity/mutation `chancePct`, species `basePrice` & `spawnWeight`) remain unchanged.

| Config Path | Old | New | Reason |
|---|---:|---:|---|
| `movement.carryingSpeedPxPerSec` | `120` | **`150`** | Must equal `baseSpeedPxPerSec * carryingSpeedRatio` (`200 * 0.75`). Reduces adjacent-base carry time from 6.33 s to 5.07 s so raiding is viable while keeping tag rate at 72.7%. |
| `movement.carryingSpeedRatio` | `0.6` | **`0.75`** | Lifts steals/round from 3.93 → 12.18 (100% of rounds have steals) and Legendary heists from 0.11 → 1.05/round without making defense weak. |
| `conveyor.spawnIntervalMs` | `4000` | **`3000`** | Increases belt throughput (75 → 100 spawns/round) so creatures reach mid/right bases and Legendary spawns average ~3/round. |
| `conveyor.rideDurationMs` | `12000` | **`15000`** | Slows belt travel from 93.3 → 74.7 px/s (`1120 px / 15 s`), giving players time to react to global Legendary announcements and reach spawns from further bases. |
| `conveyor.maxVisibleItems` | `3` | **`5`** | Matches `rideDurationMs / spawnIntervalMs` (`15000 / 3000 = 5`) so active spawns are never throttled by slot cap. |
| `economy.startingCash` | `100` | **`120`** | Smooths minute-0 opening so players can afford an early Tier-2/3 creature or pair of starters while income is scaled down to 0.6×. |
| `economy.bankValueRatePct` | `50` | **`70`** | Raises creature share of net worth (12.1% → 20.7%) so late-round steals move the leaderboard meaningfully and persistent creatures matter more than disposable cash. |
| `rarities[1].priceMultiplier` (Rare) | `3` | **`2`** | Creates a clean `1× / 2× / 4× / 8×` rarity price ladder that stays buyable across the entire 5-minute curve. |
| `rarities[1].incomeMultiplier` (Rare) | `3` | **`2`** | Matches Rare price step to keep payback consistent (~33 s). |
| `rarities[2].priceMultiplier` (Epic) | `8` | **`4`** | Keeps Epic spawns affordable in minutes 1–3 instead of expiring on the belt. |
| `rarities[2].incomeMultiplier` (Epic) | `8` | **`4`** | Prevents mid-game Epic snowballing (`Gini` reduction). |
| `rarities[3].priceMultiplier` (Legendary) | `25` | **`8`** | Brings mid-tier Legendaries into 240–2,080 cash range; improves buy rate (51.4% → 56.2%) despite lower cash inflation and drives 1.05 Legendary steals/round. |
| `rarities[3].incomeMultiplier` (Legendary) | `25` | **`7`** | Slightly lower income than price (`7×` vs `8×`) keeps Legendary bank value huge for stealing/NFTs while reducing autowin rate from 57.6% → 30.4%. |
| `mutations[2].incomeMultiplier` (Diamond) | `5` | **`3`** | Tames zero-price-cost mutation snowball while still giving a strong 3× income and bank value bonus. |
| `mutations[3].incomeMultiplier` (Rainbow) | `10` | **`5`** | Prevents 1% Rainbow rolls (bought at 1× price) from printing 25,000+ cash; reduces Rainbow owner win rate from 46.7% → 33.1%. |
| `species[0..11].baseIncomePerSec` | `1, 1.5, 2, 3, 4, 5, 7, 9, 12, 15, 20, 28` | **`0.6, 0.9, 1.2, 1.8, 2.4, 3, 4.2, 5.4, 7.2, 9, 12, 16.8`** | Uniform `0.6×` scaling stretches base payback from ~20 s → ~33 s (exact integer milli-cash values), curbing late-game idle cash bloat (`mean NW 8,577 → 4,604`, `Gini 0.494 → 0.251`). |
| `doorLock.durationMs` | `45000` | **`30000`** | Replaces long 45 s turtle shields with sharper 30 s tactical lock windows. |
| `doorLock.rechargeMs` | `60000` | **`70000`** | Clean 100 s total lock cycle (`30%` max uptime cap vs `42.9%`), creating predictable raid openings when locks expire. |
| `insurance.cost` | `50` | **`70`** | Prevents late-game insurance spam from printing cash once steals rise to 12/round; balances loss ratio at 0.97 (`−2.4` EV). |
| `insurance.durationMs` | `60000` | **`75000`** | Extends coverage window slightly so players cover more than one full rival raid cycle per purchase. |
| `insurance.payoutBankValuePct` | `100` | **`80`** | Retains strong downside protection (80% of elevated 70% bank value = 56% of base buy price × mutation) without incentivizing players to let rivals steal insured creatures for arbitrage. |

---

## 5. Spatial Finding from `arena.json` (Out-of-Config Map Recommendation)

Running the simulator on the exact [`packages/shared/map/arena.json`](../packages/shared/map/arena.json) geometry surfaced a structural **left-to-right conveyor asymmetry** that config tuning alone can only partially mitigate:

![Win rate by arena base slot and player archetype](charts/base_slot_and_archetype_fairness.png)

| Base Slot | Position | Dist to Belt Spawn `(400, 640)` | Carry Time from Spawn (150 px/s) | Baseline Win % | Proposed Win % |
|---|---|---:|---:|---:|---:|
| **Base 0** | Top-Left (`x=384`) | **368 px** | **2.45 s** | 46.38% | 41.06% |
| **Base 3** | Bottom-Left (`x=384`) | **368 px** | **2.45 s** | 47.42% | 40.22% |
| **Base 1** | Top-Middle (`x=960`) | 685 px | 4.57 s | 2.58% | 2.46% |
| **Base 4** | Bottom-Middle (`x=960`) | 685 px | 4.57 s | 2.30% | 2.40% |
| **Base 2** | Top-Right (`x=1536`) | 1,217 px | 8.11 s | 0.56% | **6.68%** |
| **Base 5** | Bottom-Right (`x=1536`) | 1,217 px | 8.11 s | 0.76% | **7.18%** |

**Why this happens:**
1. **Left seats (0 & 3)** sit directly above/below `belt.startPx = (400, 640)`. Even when right-side players camp the left end of the belt, Left seats complete a buy→deposit→return round trip in **~4.3 s** vs **~14.2 s** for Right seats (2 & 5), giving Left seats first pick on fresh spawns AND only one adjacent neighbor (`640 px`) to defend against.
2. **Middle seats (1 & 4)** sit in the **raid crossfire** of two `640 px` neighbors (Left and Right) plus a `736 px` across-plaza neighbor, suffering more than **2× as many incoming steals** as Left seats (`2.67` vs `1.27` per round in diagnostics).
3. Increasing belt supply (`3 s` spawn, `5` visible) and carry speed (`0.75×`) raises Right-seat win rates **10×** (`0.66% → 6.93%`), while archetype win rates stay healthy across all 6 playstyles (`12.3%–19.6%`).

**Recommendation for Barış / Selim (outside `game-config.json`):**
- **Option A (lowest code impact):** Alternate conveyor spawn direction (`left → right` on even spawns, `right → left` on odd spawns) in `crank_tick`. Symmetrizes Left (0/3) and Right (2/5) seats with zero map changes.
- **Option B:** Spawn creatures at the **center** `(960, 640)` traveling alternately left and right, or enforce a brief **2 s pickup grace window** after spawn so items reach the central corridor before anyone can grab them.

---

## 6. Belt direction modes (issue #13)

To evaluate [issue #13](https://github.com/barisparlakk/snatchers/issues/13) ahead of adding per-item belt direction on-chain, we ran **5,000 rounds** (`--seed 42`, 6 players) against the current [`packages/shared/game-config.json`](../packages/shared/game-config.json) (which incorporates the §4 tuned economy) across three belt spawn modes:

- **`ltr` (default / current):** Every spawn starts at `belt.startPx = (400, 640)` and travels to `belt.endPx = (1520, 640)` over `rideDurationMs = 15 s`. Reproduces previous `ltr` results bit-for-bit.
- **`alternating` (issue #13 proposal):** Even spawns (`0, 2, 4, ...`) travel `startPx → endPx`; odd spawns (`1, 3, 5, ...`) start at `endPx = (1520, 640)` and travel `endPx → startPx` over `15 s`.
- **`center` (Option B):** Every spawn starts at the belt midpoint `(960, 640)`, alternating toward `endPx` (even) and `startPx` (odd) over the unchanged `rideDurationMs = 15 s` lifetime (`560 px / 15 s = 37.3 px/s`, keeping expiry and `maxVisibleItems = 5` unchanged while keeping all items inside `belt.pxRect`).

Reproduce with:

```bash
.venv/bin/python sim/run.py --rounds 5000 --seed 42 --belt-mode ltr          # 62.66 s (12.53 ms/rd)
.venv/bin/python sim/run.py --rounds 5000 --seed 42 --belt-mode alternating  # 65.56 s (13.11 ms/rd)
.venv/bin/python sim/run.py --rounds 5000 --seed 42 --belt-mode center       # 65.07 s (13.01 ms/rd)
```

![Conveyor belt direction modes seat fairness comparison](charts/belt_direction_modes.png)

### 6.1 Mode Summary (5,000 Rounds, `--seed 42`)

| Metric | `ltr` (current) | `alternating` | `center` |
|---|---:|---:|---:|
| **Fair share (6 seats)** | 16.67% | 16.67% | 16.67% |
| **Left seats combined (0 + 3)** | 81.28% | 50.10% | 40.54% |
| **Middle seats combined (1 + 4)** | 4.86% | **3.10%** | **19.50%** |
| **Right seats combined (2 + 5)** | 13.86% | 46.80% | 39.96% |
| **Max / Min seat win ratio** | 17.1× | 17.3× | **2.2×** |
| **Gini coefficient (mean)** | 0.251 | 0.236 | **0.202** |
| **Top / Median (Top / Bottom)** | 1.99× (3.81×) | 1.78× (3.70×) | **1.67× (2.92×)** |
| **Grabs / Completed steals / rd** | 46.20 / 12.18 | 41.65 / 10.49 | 48.40 / 9.74 |
| **First raid median (≤ 90 s)** | 51.0 s (100.0%) | 54.8 s (99.2%) | **38.8 s (100.0%)** |
| **Legendary buy % / stolen / rd** | 56.2% / 1.05 | 57.7% / 1.03 | 56.6% / 1.03 |
| **Insurance loss ratio (net EV)** | 0.97 (−2.4) | 0.92 (−5.9) | **1.01 (+0.4)** |
| **Wall-clock runtime (5,000 rd)** | 62.66 s | 65.56 s | 65.07 s |

### 6.2 Per-Base Breakdown

#### Mode: `ltr` (current)

| Base Slot | Position | Win % | Mean Net Worth | Buys / Rd | Grabs / Rd | Steals Completed / Rd | Stolen From / Rd |
|---|---|---:|---:|---:|---:|---:|---:|
| **Base 0** | Top-Left (`x=384`) | 41.06% | 6,746 | 15.54 | 6.38 | 1.61 | 1.24 |
| **Base 1** | Top-Middle (`x=960`) | 2.46% | 3,358 | 10.38 | 7.96 | 1.55 | 2.78 |
| **Base 2** | Top-Right (`x=1536`) | 6.68% | 3,913 | 6.63 | 8.76 | 3.27 | 2.07 |
| **Base 3** | Bottom-Left (`x=384`) | 40.22% | 6,621 | 15.64 | 6.32 | 1.43 | 1.23 |
| **Base 4** | Bottom-Middle (`x=960`) | 2.40% | 3,200 | 10.52 | 8.00 | 1.31 | 2.82 |
| **Base 5** | Bottom-Right (`x=1536`) | 7.18% | 3,787 | 6.74 | 8.78 | 3.02 | 2.05 |

#### Mode: `alternating` (issue #13 proposal)

| Base Slot | Position | Win % | Mean Net Worth | Buys / Rd | Grabs / Rd | Steals Completed / Rd | Stolen From / Rd |
|---|---|---:|---:|---:|---:|---:|---:|
| **Base 0** | Top-Left (`x=384`) | 25.60% | 5,972 | 11.52 | 6.90 | 2.09 | 1.66 |
| **Base 1** | Top-Middle (`x=960`) | 1.62% | 3,155 | 9.22 | 7.06 | 1.43 | 2.02 |
| **Base 2** | Top-Right (`x=1536`) | 23.96% | 5,837 | 11.44 | 6.87 | 1.98 | 1.58 |
| **Base 3** | Bottom-Left (`x=384`) | 24.50% | 5,858 | 11.61 | 6.91 | 1.92 | 1.64 |
| **Base 4** | Bottom-Middle (`x=960`) | 1.48% | 3,113 | 9.35 | 7.00 | 1.23 | 2.02 |
| **Base 5** | Bottom-Right (`x=1536`) | 22.84% | 5,748 | 11.46 | 6.91 | 1.84 | 1.56 |

#### Mode: `center` (midpoint spawn, alternating left/right)

| Base Slot | Position | Win % | Mean Net Worth | Buys / Rd | Grabs / Rd | Steals Completed / Rd | Stolen From / Rd |
|---|---|---:|---:|---:|---:|---:|---:|
| **Base 0** | Top-Left (`x=384`) | 20.60% | 5,182 | 8.51 | 8.75 | 2.20 | 1.16 |
| **Base 1** | Top-Middle (`x=960`) | 10.16% | 4,243 | 15.34 | 6.72 | 1.00 | 2.58 |
| **Base 2** | Top-Right (`x=1536`) | 20.22% | 5,073 | 8.65 | 8.68 | 2.02 | 1.17 |
| **Base 3** | Bottom-Left (`x=384`) | 19.94% | 5,026 | 8.59 | 8.84 | 1.94 | 1.15 |
| **Base 4** | Bottom-Middle (`x=960`) | 9.34% | 4,136 | 15.55 | 6.64 | 0.75 | 2.56 |
| **Base 5** | Bottom-Right (`x=1536`) | 19.74% | 4,941 | 8.60 | 8.78 | 1.82 | 1.12 |

### 6.3 Reading & Recommendation

- **Under `alternating`, middle seats (1 & 4) become *worse* outliers:** Alternating the two ends balances Left (`25.6% / 24.5%`) and Right (`24.0% / 22.8%`; the slight ~1.6 pp Left edge comes from Spawn #0 at `t = 0` always starting Left), but starves Middle seats even further — their win rate drops from `2.46% / 2.40%` down to **`1.62% / 1.48%`** (`3.1%` combined; the four corners take **96.9%** of rounds, leaving max/min seat skew at **17.3×**). Because every spawn appears at a corner, Middle seats never get first pick (`9.2–9.4` buys/rd vs `11.4–11.6` for corners) while remaining exposed to two adjacent `640 px` neighbors (`2.02` stolen-from/rd vs `1.56–1.66` for corners).
- **`center` is substantially fairer across all 6 seats and healthier for the match:** Spawning at the midpoint `(960, 640)` gives Middle seats first-pick access (`15.3–15.6` buys/rd vs `8.5–8.7` for corners), which directly counterbalances their two-neighbor raid crossfire (`2.56–2.58` stolen-from/rd vs `1.12–1.17` for corners) instead of letting them snowball. Middle-seat win rate rises **6.3×** over `alternating` (`3.10% → 19.50%` combined, `10.16% / 9.34%`), corners stay tightly symmetric (`19.7%–20.6%`), max/min seat win ratio collapses from `17.3×` → **`2.2×`**, overall Gini drops to **`0.202`**, first raids fire faster (`median 38.8 s`, `100% ≤ 90 s`), and insurance lands at near-exact break-even (`loss ratio = 1.01`).

### 6.4 Sensitivity checks

`center` differs from the other modes in two more ways: items cover half the distance in the same 15 s (37.3 instead of 74.7 px/s), and idle bots wait closer to the belt midpoint. Neither explains the result (2,000 rounds each, `--seed 7`):

| Variant | Base 1 / 4 win % | Corner win % (min to max) | Gini |
|---|---:|---:|---:|
| `alternating` | 2.05 / 1.25 | 22.10 to 27.00 | 0.239 |
| `alternating`, idle weights from `center` | 1.40 / 1.45 | 22.95 to 26.00 | 0.239 |
| `center` | 8.50 / 9.45 | 19.10 to 21.15 | 0.200 |
| `center`, idle weights from `alternating` | 9.45 / 10.15 | 19.15 to 20.75 | 0.203 |
| `center` at normal belt speed (7.5 s ride) | 8.50 / 8.80 | 20.25 to 21.05 | 0.201 |

At normal belt speed each item is on the belt for 7.5 s instead of 15 s, so about 2 to 3 are visible at once instead of 5.

Middle seats still win about half as often as corners under `center`. It is the fairest of the three modes, not a full fix.

> **Recommendation:** `center` (midpoint spawn, alternating right and left) over `alternating`. `alternating` balances left and right but leaves the middle seats at about 1.5% each; `center` cuts the max/min seat skew from `17.3×` to `2.2×` with no map changes. Both need the same per-item direction field on-chain.

---

## 7. Model Fidelity & Simplifications

### Faithfully modeled from `docs/GAME_DESIGN.md` & `arena.json`
- Exact wall bitmap walkability (`wallBitmap`), base footprints, door lines (`y = 272` top / `y = 1008` bottom), inward door-crossing detection, pedestal positions, spawn points, bank kiosks, and belt polyline (`400 → 1520, y = 640`).
- Conveyor spawn cadence, ride expiry, `maxVisibleItems`, weighted species roll, independent VRF-equivalent rarity and mutation rolls, exact price/income/bank-value formulas.
- Base speed vs carry speed, 1-creature carry limit, income settled every `incomeSettleIntervalMs` (`carriedEarnsIncome = false`), kiosk selling when pedestals are full.
- Stealing from unlocked rival bases, continuous closest-approach tagging within `tagRangePx` (`40 px`) by original owner only, `tagStunDurationMs` (`1.5 s`) stun and snap-back.
- Remote door locks (`durationMs` + `rechargeMs`), blocking rival inward entry without expelling intruders already inside (`expelsIntruders = false`).
- Bank-kiosk insurance (`cost`, `durationMs`, 1 pedestal per purchase, `payoutBankValuePct` paid immediately on completed steal).
- End-of-round freeze, return of carried creatures to their owners, and net worth calculation (`cash + pedestal bank values + carried bought creature`).

### Explicit simplifications
1. **Discrete 4 Hz tick (`dt = 0.25 s`) vs 10 Hz / 50 ms ER slots:** Crank ticks (1 s), spawns (3–4 s), stuns (1.5 s), and locks (30–70 s) all fall on exact tick boundaries. To prevent tunneling at `dt = 0.25 s`, tagging uses exact analytical segment-to-segment closest approach over `[t, t + dt]`, and door-line deposits use exact segment crossing.
2. **Waypoint routing instead of tile-by-tile A\*:** Verified against `wallBitmap` on load that the central plaza (`x = 192..1728, y = 288..992`) and all base interiors have zero interior wall obstacles, so straight-line plaza routing chained through base door thresholds is exact for shortest wall-free paths and avoids per-tick A\* overhead.
3. **Zero network / VRF latency:** Moves, buys, grabs, tags, and VRF rolls resolve instantaneously without ER round-trip jitter (~100 ms) or VRF callback delay. Human reaction time to raid alerts is modeled explicitly per archetype (`0.45–0.70 s`).
4. **Full visibility (no PER silhouettes):** Simulated players evaluate rival pedestals directly rather than scouting hidden silhouettes (consistent with the gated status of PER in `docs/ARCHITECTURE.md` §7).
5. **No explicit human vs bot asymmetry:** All 4–6 seats run from a shuffled pool of 6 distinct playstyles (`balanced`, `raider`, `farmer`, `bandit`, `turtle`, `whale_hunter`) with identical rules and no special privileges.
6. **No `drop()` feints:** Players only drop a carried creature if all 6 pedestals are full and the carried creature is weaker than every owned pedestal.
