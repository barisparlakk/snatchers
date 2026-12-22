# Balance pass (B-28)

**Decision: keep [`game-config.json`](../packages/shared/game-config.json) as it is.** In the live
rounds we have, the spread between players is what the simulator predicts. Players earn about half as
much cash as predicted, but that points at how the rounds were played, not at the prices. The biggest
unfairness is which bases a four-player room uses, and that needs no config change.

**The ten human-vs-bot rounds this task asks for have not been played.** This pass uses rounds that
were already in the database. The sheet for the real ten is [at the end](#sheet-for-ten-human-rounds).

## What the live data is

An export of the devnet database from 22 December 2026: 33 rooms, 28 of them with results.

| Rooms with results | Count | Used below |
|---|---:|---|
| Settled, with bots, and the human seat did something | 8 | yes |
| Settled, with bots, but every human seat still held exactly the starting 120 cash | 2 | only for wins by base |
| Settled, no bots (early test rooms, mostly idle) | 5 | no |
| Never settled (status `ended`). Most seats barely played or not at all | 13 | no |

Limits:

- **Eight rounds is a small sample.** It can show a large gap, not a fine one.
- **"Human" mostly means a developer testing.** At least one of these seats was a script
  ([room 11](../docs/devnet-logs.md)). Nothing here says how a new player does.
- **Steals and tags are not usable.** Rooms before 34 finished before the watcher was running, so a 0
  can mean "not recorded". Room 11 has 0 steals in the database and 21 in its transaction log. Room 34
  was picked up when it was already running, and its human seat was idle.
- The settled rounds are taken as played to the bell. The export can't show a bot that stopped halfway.
- The export has no purchases, locks, insurance or timings.

## Settings

Live rooms differ from the setup in [`report.md`](./report.md), so the simulator got options to match:

| | `report.md` | Live rooms with bots | Option |
|---|---|---|---|
| Players | 6 | 4, on bases 0 to 3, in a room of 5 seats | `--players 4` |
| Belt | starts at the left end | starts in the middle, both ways, 7.5 s to the end | `--belt-mode live` |
| Reach to buy and grab | 48 px | 40 px | `--interact-range 40` |
| Round | 300 s | 300 s | none |

## Simulated and live rounds

| | Sim (5,000 rounds) | Live (8 rounds) |
|---|---:|---:|
| Net worth, median | 4,932 | **2,268** |
| Net worth, p10 to p90 | 2,687 to 9,241 | 761 to 4,153 |
| Winner's net worth, mean | 8,944 | **3,972** |
| Top / median | 1.56× | 1.61× |
| Top / bottom | 2.65× | 2.89× |
| Gini | 0.20 | 0.22 |
| Cash share of net worth (the rest is creatures) | 78% | 80% |

Live bots had a median net worth of 2,452, the human seats 1,659.

Room 11 is the only live round with a full count of actions, from its
[transaction log](../docs/devnet-logs.md). The last column plays the real bot brain offline, without a
network:

| Per round | Sim | Live, room 11 only | Bot brain offline |
|---|---:|---:|---:|
| Purchases | 52 | **21** | 44 |
| Failed purchases | not modelled | **69** | 4 |
| Grabs | 31 | 30 | 33 |
| Steals | 4 | **21** | 11 |
| Tags | 26 | **9** | 22 |

## Findings

### 1. The spread matches. Keep.

Top / median, top / bottom, Gini and cash share are all close to the simulation. These are what the
B-13 tuning was for, and nothing here argues against it.

### 2. Live players earn about half. Keep, and look at failed purchases first.

The live median is below the simulator's 10th percentile, so this is more than bad luck. It isn't the
bots' strategy either: the same brain offline buys 44 creatures and ends with a median of 6,500 to
7,400. In room 11 the players sent 90 purchases and 69 failed. Fewer creatures early means less income
for the rest of the round.

One round doesn't prove the cause. But raising income in the config would hide the problem, and would
make rounds too rich once purchases work. Next step, outside the config: count failed purchases per
round and their error.

### 3. Tagging looks much harder live. Needs human rounds.

In room 11, 21 of 30 grabs became steals (70%). The simulator says 13%, the brain offline about 33%.
25 of 34 tags failed, most likely because the thief had moved on by the time the tag arrived. If this
holds, stealing is too safe and insurance pays out more than planned. The knobs would be
`movement.carryingSpeedRatio` and `stealing.tagRangePx`, but one bot round is not enough to touch them.
The program also uses `tagRangePx` as the reach for buying and grabbing, so raising it helps thieves too.

### 4. Four-player rooms use an unfair set of bases. Change, but not in the config.

A guest room fills bases 0, 1, 2 and 3 and leaves 4 and 5 empty. Base 2 then has few neighbours, and
base 1 sits between two rivals. Taking the four corners instead makes it even:

| Wins | Base 0 | Base 1 | Base 2 | Base 3 | Base 5 |
|---|---:|---:|---:|---:|---:|
| Sim, bases 0 to 3 (now) | 13% | 8% | **46%** | 32% | |
| Live, 10 settled rounds with bots | 2 | 1 | **6** | 1 | |
| Sim, corners 0, 2, 3, 5 | 23% | | 26% | 24% | 26% |

It is worse for the guest, who always gets base 0, while the hard bot normally gets base 2
(`playCrew` hands out normal, hard, easy in seat order). So base and difficulty are mixed in the live
wins, and the simulator, where all bases get the same players, is the better evidence.

The page picks the bases when it joins, so this needs no program upgrade. The places to change are
`apps/web/lib/onboarding/crew.ts` and `guest.ts`, and `apps/bots/src/node/watcher.ts`: fill 0, 2, 3 and
5 first, then 1 and 4.

### 5. Human against bots: no conclusion. Needs human rounds.

The human seat finished 1st twice, 2nd once and 4th five times in eight rounds. From base 0 the
simulator already expects 1st in 13% and 4th in 33% of rounds, with equal players. Test sessions can't
tell a hard bot from a tester who stopped playing.

### 6. `report.md` still describes the shipped config, with three caveats. Keep.

The proposed config is the shipped one: the files differ only in their `$schema` path. The standard
5,000-round run reproduces the "Proposed" column of its section 2 exactly. But:

- The "Baseline" column is the config from before the tuning.
- The headline numbers use a belt that starts at the left. The game's belt starts in the middle.
- They are for six players, while guest rooms have had four.

With the live belt and reach, a full room of six gives:

| | `report.md`, section 2 | Live belt and reach |
|---|---:|---:|
| Net worth, median | 3,889 | 4,021 |
| Gini | 0.251 | 0.200 |
| Top / median | 1.99× | 1.65× |
| Steals per round | 12.2 | 9.8 |
| Insurance loss ratio | 0.97 | 1.01 |

### 7. Corner bases moved 3 tiles outward (B-02)

All numbers above, and those in `report.md`, are from the earlier map, with the corner bases at tile
x = 8 and 44. They are now at x = 5 and 47, so neighbours are 13 tiles apart instead of 10. Wins per
base, live belt and reach, 10,000 rounds per row (seeds 42 and 7; 2 and 5 tiles: seed 42 only):

| Moved by | Six: base 0 | 1 | 2 | 3 | 4 | 5 | Corners: base 0 | 2 | 3 | 5 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 tiles (before) | 22% | 8% | 22% | 20% | 7% | 20% | 24% | 26% | 24% | 26% |
| 2 tiles | 21% | 13% | 19% | 18% | 11% | 19% | 25% | 27% | 24% | 25% |
| **3 tiles (now)** | 19% | 14% | 18% | 18% | 13% | 18% | 24% | 26% | 24% | 26% |
| 4 tiles | 17% | 16% | 18% | 17% | 15% | 17% | 25% | 26% | 23% | 26% |
| 5 tiles | 16% | 18% | 17% | 16% | 18% | 16% | 23% | 25% | 25% | 26% |

In a full room the middle bases used to lose, because they sit between two rivals. More distance helps
them. Four corners stay even. The real bot brain offline shows no such gain for the middle bases
(about 2% and 5% of wins, before and after), so don't count on it.

From spawn to the middle of the belt and home with a creature now takes a corner base about 10.0 s
instead of 9.0 s. To the nearest end of the belt it is 5.4 s instead of 5.2 s.

## Commands

From the repo root, with `sim/.venv` set up as in `report.md`. The export holds player keys, so it is
not in the repo, and the live columns need a copy of it.

```bash
# Sim and live tables, wins by base, placement of the human seat
sim/.venv/bin/python sim/balance_pass.py --live path/to/live-rounds.json

# The real bot brain offline
pnpm install --frozen-lockfile && pnpm build && node sim/brain_rounds.mjs

# report.md, section 2, "Proposed"
sim/.venv/bin/python sim/run.py --rounds 5000 --seed 42

# Six players with the live belt and reach
sim/.venv/bin/python sim/run.py --rounds 5000 --seed 42 --belt-mode live --interact-range 40

# Tests
sim/.venv/bin/python -m unittest discover -s sim -p "test_*.py"
```

The brain's own offline stepper has no belt that starts in the middle, so `brain_rounds.mjs` runs one
from each end. Its totals agree between the two, but it can't be used to compare bases.

## Sheet for ten human rounds

**Not done yet: no row below has been played.** Rules, so the rounds can be compared:

- A person plays to the bell, with the tab in front the whole time. The bots may run in that tab.
- At least three different people, and at least five rounds by someone new to the game.
- Let the round settle, and have the watcher running from before the start, so that steals and tags
  are recorded.
- Don't change the config or the bots between rounds. Fix the bases (finding 4) before the first one.

Rank, net worth, steals and tags are in the `results` table afterwards. The rest has to be written down.

| # | Room | Player (new?) | Base | Rank | Own net worth | Winner's net worth | Steals by / from you | Tags by you | Tags that missed | Purchases that failed | First raid on you (m:ss) | Used lock / insurance | Fun 1–5, and why |
|---:|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | | | | | | |
| 2 | | | | | | | | | | | | | |
| 3 | | | | | | | | | | | | | |
| 4 | | | | | | | | | | | | | |
| 5 | | | | | | | | | | | | | |
| 6 | | | | | | | | | | | | | |
| 7 | | | | | | | | | | | | | |
| 8 | | | | | | | | | | | | | |
| 9 | | | | | | | | | | | | | |
| 10 | | | | | | | | | | | | | |

What would change the config after that:

- More than half of all grabs become steals, and most tags miss: slow carriers down
  (`movement.carryingSpeedRatio`) and simulate it first.
- Net worth is still half of the simulation although purchases work: revisit income.
- New players finish last in more than half of their rounds from a corner base: make the bots easier
  first, then look at the config.
