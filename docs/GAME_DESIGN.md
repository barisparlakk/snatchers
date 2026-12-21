# Snatchers — Game Design

All numbers below are **starting values**. They live in `packages/shared/game-config.json`
and are tuned by the economy simulation (task B-13) before launch. The Rust program reads
the same values through a generated `constants.rs` (task S-03), so client, bots and program
never disagree.

Numbers below were tuned by the economy simulation (B-13, see `sim/report.md`).

## 1. One-line pitch

Steal-a-Brainrot-style base raiding, onchain: the creatures on your pedestals really belong
to you, and someone can really steal them.

## 2. Session overview

| Property | Value |
|---|---|
| Players per room | 4–6 (humans + bots fill empty seats) |
| Round length | 5:00 |
| Win condition | Highest **net worth** when the bell rings |
| Net worth | `cash + Σ bank value of creatures on your pedestals (+ carried)` |
| After the round | Keep your creatures: cash out to Core NFTs, sell to the bank, or list for other players |

## 3. Map

- World: **1920 × 1280 px**, tile size **32 px** → 60 × 40 tile grid.
- **Plaza** in the centre with the **conveyor belt** running from the middle to both ends.
- **6 base slots** arranged around the plaza (3 top, 3 bottom). Rooms with fewer players
  leave the extra bases empty (greyed out, not enterable).
- Each base: 8 × 6 tiles, walls 1 tile thick, **one door** facing the plaza (2 tiles wide).
- **Base line** = the door threshold. Crossing it *inward* while carrying = deposit.
- **Pedestals**: 6 per base, fixed positions inside the base.
- Tilemap authored in **Tiled** (`assets/maps/arena.tmj`); collision layer exported to
  `game-config.json` as a bitmap so the program can validate positions.

## 4. Movement

| Property | Value |
|---|---|
| Base speed | 200 px/s |
| Carrying speed | 150 px/s (75%) |
| Client send rate | 10 Hz (only when the position changed) |
| Max step per `move` tx | 32 px (program rejects larger steps; tolerance for jitter) |
| Collision | Program rejects endpoints inside wall tiles or inside a **locked** rival base |

Controls: WASD / arrows to move, **E** = interact (buy / grab / place), **Space** = tag,
**Q** = lock door, **1** = buy insurance (when in own base). Mobile: virtual joystick +
3 buttons (stretch, see PIPELINE P8).

## 5. Conveyor and buying

- A new creature spawns in the **middle** of the belt every **3 s**, moving right and left in
  turn. It takes **7.5 s** to reach the end and fall off (the full belt is a **15 s** ride).
  Spawning in the middle keeps the seats fairer (`sim/report.md` §6).
- Up to **5** creatures visible on the belt at once.
- Each spawn's **species** is weighted random; **rarity** and **mutation** come from VRF.
- Price tag shown above the creature. Walk up, press **E** → if cash ≥ price, you're now
  carrying it (carry speed applies). Carry it home and press **E** at a free pedestal, or
  simply cross your base line → auto-placed on the first free pedestal.
- If all 6 pedestals are full, you can't deposit — sell one first (bank kiosk in your base).

### Rarity (VRF)

| Rarity | Chance | Price × | Income × | Visual |
|---|---|---|---|---|
| Common | 60% | 1 | 1 | plain |
| Rare | 25% | 2 | 2 | blue glow |
| Epic | 12% | 4 | 4 | purple glow + particles |
| Legendary | 3% | 8 | 7 | gold beam, screen-wide announcement |

### Mutation (VRF, independent roll)

| Mutation | Chance | Income × | Visual |
|---|---|---|---|
| None | 85% | 1 | — |
| Gold | 10% | 2 | gold tint |
| Diamond | 4% | 3 | crystalline shader |
| Rainbow | 1% | 5 | hue-cycling shader |

## 6. Creatures (12 original species)

No Brainrot characters. All art is original (see ARCHITECTURE §9).

| # | Species | Base price | Base income /s | Spawn weight |
|---|---|---|---|---|
| 0 | Pebblehog | 20 | 0.6 | 18 |
| 1 | Toastrat | 30 | 0.9 | 16 |
| 2 | Mopsy | 45 | 1.2 | 14 |
| 3 | Snorklet | 60 | 1.8 | 12 |
| 4 | Cactopus | 80 | 2.4 | 10 |
| 5 | Wobblin | 110 | 3 | 8 |
| 6 | Couchbear | 150 | 4.2 | 7 |
| 7 | Glimp | 200 | 5.4 | 5 |
| 8 | Bananaut | 260 | 7.2 | 4 |
| 9 | Frogsworth | 340 | 9 | 3 |
| 10 | Sprinkle Shark | 450 | 12 | 2 |
| 11 | Quackazoid | 600 | 16.8 | 1 |

`price = base_price × rarity_price_mult` (mutation does not raise conveyor price — it's a
lucky bonus). `income = base_income × rarity_income_mult × mutation_income_mult`.

**Bank value** (sell-to-bank floor) = `70% × base_price × rarity_price_mult × mutation_income_mult`.

## 7. Income

- Every creature on a pedestal pays its `income` per second to the base owner.
- Settled by the crank every **1 s** (see ARCHITECTURE §5). Creatures being carried earn nothing.
- Starting cash: **120**.

## 8. Stealing

1. Walk into a rival's base through the door (only possible when their lock is **off**).
2. Stand next to a pedestal, press **E** → you grab the creature. You are now a **carrier**
   (carry speed, creature visible above your head, rival gets a red alert).
3. Run home. **Cross your own base line → the creature is yours.** It is auto-placed, and the
   ownership change is committed to Solana (explorer toast: "Stolen! View on Solana").
4. If the **owner** gets within **40 px** of you and presses **Space** → **tagged**: the
   creature snaps back to its original pedestal and you are stunned for **1.5 s**.
5. Only the **original owner** can tag a carrier of their creature (others can't steal it
   mid-carry — keeps the rules simple and readable).
6. You can carry only **one** creature at a time (bought or stolen).
7. Press **E** while carrying outside any base to **drop**: a dropped *stolen* creature returns
   to its owner instantly; a dropped *bought* creature goes back to the belt.

## 9. Door lock

| Property | Value |
|---|---|
| Lock duration | 30 s |
| Recharge after lock ends | 70 s |
| Effect | Rival players cannot cross your door line inward |
| Activation | Press **Q** while anywhere (remote-lock) |
| Intruders inside when lock activates | Not expelled; they can still leave (and carry out) |

The skill: watch rivals' lock timers (shown as a ring over every base door) and raid the
moment one drops.

## 10. Insurance

- Buy at your bank kiosk: **70 cash**, covers **one pedestal for 75 s**.
- If an insured creature is stolen, you get **80% of its bank value** paid instantly.
- Softens the "I got robbed" feeling without stopping the steal.

## 11. End of round

- Bell at 5:00 (crank). Movement freezes, any carried creature returns to its owner. Bought carries go to the first free, unreserved pedestal. If none is available, the buyer receives bank value in cash.
- Results screen: ranking by net worth, biggest steal, most stolen-from, MVP creature.
- Each player then chooses per creature:
  - **Cash out** → minted as a **Metaplex Core NFT** to their wallet (Magic Action on commit).
  - **Sell to bank** → receive bank value in the off-round balance (devnet test token).
  - **List** on the marketplace (after cash-out) for other players to buy.
- Cash itself is round-only (it resets); creatures are what persist.

## 12. Optional module: Silhouettes (PER)

Rivals see only black silhouettes on your pedestals (species/rarity/mutation hidden) until
they **step inside** your base. Turns scouting into a skill. Gated behind spike S-SP5 — see
ARCHITECTURE §7 for the honest constraints. If the spike fails, this module ships as
**not included** and the pitch never claims privacy.

## 13. Bots (design intent)

Bots exist so **one judge alone** gets a full, dramatic game. Requirements:

- Fill every empty seat within 2 s of a room being created.
- At least one bot raids the human's base within the **first 90 s**.
- Bots chase and tag the human when the human steals from them.
- Bots use locks and insurance; they lose sometimes (beatable on default difficulty).
- Bots play through the same onchain instructions as humans (no special privileges).

Difficulty: **Easy** (slow reactions, no lock timing), **Normal** (default), **Hard**.

## 14. Feel and feedback (the "juice" list)

- Legendary spawn: screen shake, gold beam, global announcement + sound sting.
- Being stolen from: red edge flash, alarm sound, arrow pointing to the thief.
- Successful steal: confetti, "+value" popup, Solana explorer toast.
- Tag: freeze-frame 80 ms, "TAGGED!" text, snap-back animation.
- Lock rings over each door; countdown digits when < 10 s.
- Income tick: small coin particles from pedestals every second.
