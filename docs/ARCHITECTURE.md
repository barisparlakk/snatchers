# Snatchers — Architecture

> MagicBlock APIs move fast. Every SDK call named here must be checked against the current
> MagicBlock docs and the forked templates during Phase 0 spikes (PIPELINE P0). If a spike
> contradicts this doc, update this doc first, then the code.

## 1. Repo layout (pnpm monorepo)

```
snatchers/
├─ programs/snatchers/          # game Anchor program (Rust)       — Selim (bot seats: Barış)
│  └─ src/{lib.rs, state/, instructions/, constants.rs (generated)}
├─ programs/snatchers-market/   # marketplace Anchor program (L1)  — Barış
├─ packages/
│  ├─ shared/                   # game-config.json, map collision bitmap,
│  │                            #   codegen → constants.rs + constants.ts — Selim + Barış
│  └─ sdk/                      # TS SDK: IDL types, PDA helpers, tx builders,
│                               #   ER/L1 connections, session keys, subscriptions — Selim
├─ apps/
│  ├─ web/                      # Next.js shell (Selim) + game client (Barış)
│  │  ├─ app/                   #   routes: /, /play/[room], /results/[room], /market, /me
│  │  └─ game/                  #   3D arena (Three.js), menus, HUD, netcode, input, audio
│  ├─ bots/                     # Node bot runner (A*, state machine)  — Barış
│  └─ services/                 # faucet API, room watcher → Supabase  — Barış
├─ sim/                         # Python economy simulation             — Barış
├─ assets/                      # maps (Tiled), sprites, shaders, sfx    — Barış
├─ tests/                       # Anchor/MagicSVM program tests          — Selim
│                               # e2e (Playwright) + load tests          — Barış
└─ docs/
```

## 2. System diagram

```
 Browser (Next.js + Three.js)                   Bot runner (Node)
   │  burner key / Phantom + session key           │  N bot keypairs + session keys
   │  move/buy/grab/tag/deposit @10Hz              │  same instructions as humans
   ▼                                               ▼
 ┌──────────────────── MagicBlock Ephemeral Rollup (devnet) ────────────────────┐
 │ Room · PlayerState×6 · Base×6  (delegated accounts)                          │
 │ crank_tick every 1s: conveyor, income, locks, bell                           │
 │ VRF callback: rarity + mutation for next spawn                               │
 │ deposit(stolen) → commit Base accounts → visible on Solana                   │
 └───────────────┬──────────────────────────────────────────────────────────────┘
                 │ commit / commit+undelegate + Magic Action
                 ▼
 Solana devnet (L1): Config · Room/Base snapshots · Metaplex Core NFTs · Listings
                 │
                 ▼
 Supabase: rooms index, leaderboard history, telemetry, faucet log  ← room watcher
```

## 3. Onchain state (Anchor)

All gameplay accounts are **delegated to the ER** for the round. Creature data is stored
**inline** in `Base` / `PlayerState` / `Room` (no per-creature accounts during play) so a
steal touches as few accounts as possible.

```rust
// ~40 bytes
pub struct CreatureRec {
    pub id: u64,            // monotonically increasing per Config
    pub species: u8,        // 0..12
    pub rarity: u8,         // 0..4
    pub mutation: u8,       // 0..4
    pub price: u32,
    pub income_milli: u32,  // income per second × 1000
    pub original_buyer: Pubkey,
    pub steal_count: u8,
}

pub struct Config {           // L1 only, PDA ["config"]
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub core_collection: Pubkey,
    pub next_room_id: u64,
    pub next_creature_id: u64,
}

pub struct Room {             // PDA ["room", room_id]  — delegated
    pub id: u64,
    pub state: RoomState,     // Lobby | Running | Ended | Settled
    pub max_players: u8,
    pub players: [Pubkey; 6], // PlayerState authorities (default = empty)
    pub start_slot: u64,
    pub end_slot: u64,
    pub conveyor: [Option<BeltItem>; 3], // CreatureRec + spawn_slot + belt position
    pub next_spawn_slot: u64,
    pub pending_roll: Option<PendingRoll>, // VRF pre-roll for the next spawn
    pub tick: u64,
}

pub struct PlayerState {      // PDA ["player", room, authority] — delegated
    pub room: Pubkey,
    pub authority: Pubkey,    // wallet or burner
    pub base_idx: u8,
    pub x: u16, pub y: u16,
    pub last_move_slot: u64,
    pub moves_in_window: u8,  // rate limit
    pub carrying: Option<Carried>, // CreatureRec + from_base + from_pedestal + kind(Bought|Stolen)
    pub cash: u64,            // milli-cash
    pub stunned_until_slot: u64,
    pub is_bot: bool,         // display only — bots have no extra powers
}

pub struct Base {             // PDA ["base", room, base_idx] — delegated
    pub room: Pubkey,
    pub owner: Pubkey,
    pub pedestals: [Option<CreatureRec>; 6],
    pub insured_until_slot: [u64; 6],
    pub lock_until_slot: u64,
    pub lock_ready_slot: u64,
}

pub struct Listing {          // L1 only, PDA ["listing", asset]
    pub seller: Pubkey,
    pub asset: Pubkey,        // Core NFT
    pub price_lamports: u64,
}
```

> Slots vs seconds: ER `Clock::unix_timestamp` is second-granular. All timers use **ER slots**.
> Spike S-SP1 measures the ER slot time on devnet; `game-config.json` stores durations in
> milliseconds and the codegen converts them to slots.

## 4. Instructions

| Instruction | Layer | Signer | Checks / effects |
|---|---|---|---|
| `init_config` | L1 | admin | create Config, Core collection |
| `create_room(max_players)` | L1 | creator | Room in Lobby |
| `join_room(base_idx)` | L1 | player | PlayerState + Base, cash = start cash |
| `delegate_room` / `delegate_player` / `delegate_base` | L1 | payer | delegate to ER (template pattern) |
| `start_round` | ER | creator or crank | state → Running, set start/end slot, pre-roll VRF |
| `move(x, y)` | ER | session key | step ≤ max_step, rate limit, not in wall bitmap, not inside locked rival base, not stunned |
| `buy(belt_slot, expected_creature_id)` | ER | session key | within radius of belt item, not carrying, cash ≥ price |
| `place(pedestal_idx)` | ER | session key | inside own base, pedestal free, carrying |
| `grab(base_idx, pedestal_idx)` | ER | session key | inside rival base, within radius, not carrying, rival base exists |
| `deposit()` | ER | session key | crossed own base line while carrying; auto-place; **if Stolen → transfer + commit both Base accounts to L1**; pay insurance if insured |
| `tag(carrier)` | ER | session key | caller is original owner of carried creature, distance ≤ tag radius → return creature, stun carrier |
| `drop()` | ER | session key | stolen → back to owner; bought → back to belt |
| `lock_door()` | ER | session key | lock_ready_slot ≤ now |
| `buy_insurance(pedestal_idx)` | ER | session key | inside own base, cash ≥ cost |
| `sell_to_bank(pedestal_idx)` | ER | session key | inside own base, add bank value to cash |
| `crank_tick()` | ER | crank | spawn from pending roll, expire belt items, settle income, expire locks/insurance, ring bell, request next VRF roll |
| `vrf_callback(randomness)` | ER | VRF oracle | fill `pending_roll` (rarity, mutation, species) |
| `end_round()` | ER | crank | freeze, return carried creatures, **commit + undelegate** all room accounts |
| `cash_out(pedestal_idxs)` | ER→L1 | player | Magic Action: mint Core NFT per creature to owner on L1 (attributes = species, rarity, mutation, steal_count, original_buyer) |
| `list / buy_listing / cancel_listing` | L1 (`snatchers-market` program) | owner / buyer | escrowed Core NFT marketplace, devnet SOL |

Errors are explicit enums (`TooFast`, `InWall`, `DoorLocked`, `NotInRange`, `AlreadyCarrying`,
`NotOwner`, `Stunned`, `NoFreePedestal`, `InsufficientCash`, …) so the client can show
precise messages and bots can learn from rejections.

## 5. Crank, VRF and timing

- **Crank**: forked from MagicBlock's *Crank Counter* template. One scheduled task per room,
  interval 1 s, calls `crank_tick`. Registered in `start_round`, cancelled in `end_round`.
- **Income**: settled in `crank_tick` (Σ income × elapsed slots). Fallback if compute is
  tight: lazy accrual with `last_settle_slot` per Base, settled on any write + every tick for
  one base in round-robin.
- **VRF pre-roll**: after each spawn, `crank_tick` requests randomness for the *next* spawn,
  so a slow callback never stalls the belt. If no roll is ready when a spawn is due, the belt
  waits (never falls back to non-VRF randomness — keeps the fairness claim honest).
- VRF integration forked from MagicBlock's VRF examples (Gachapon template uses it).

## 6. Ownership out (Magic Actions, commits)

- **Every completed steal** (`deposit` of a Stolen creature) commits the two affected `Base`
  accounts to L1. The client shows an explorer link to that commit: the judge can *see* the
  ownership flip on Solana. This is the core onchain claim of the pitch.
- **Cash-out**: forked from *Gachapon* (Core NFT mint) + *Magic Actions* templates. After
  `end_round` commits, the attached action mints one Metaplex Core asset per chosen creature
  to the owner, under the Snatchers collection.
- **Marketplace**: separate `snatchers-market` Anchor program on L1 (`list`, `buy_listing`,
  `cancel_listing`). UI on `/market`.

## 7. Private ER (Silhouettes module) — honest constraints

The goal: rivals can't see pedestal contents until they enter the base.

The problem: movement must run on the plain ER (~100 ms; PER measured ~640 ms round trip in
v10 entries), and a steal must touch both the thief's state and the base's contents
atomically. Accounts on two different rollups can't be updated atomically.

Options evaluated in spike S-SP5:

| Option | How | Verdict to test |
|---|---|---|
| A. Whole room on PER | everything in TEE, access control hides Base contents from non-owners; grant read to intruder on `enter` | feasible only if PER latency is acceptable for 10 Hz movement. Measure. |
| B. Split hidden traits | ER holds opaque creature ids + value bucket; true traits sealed in PER, revealed into ER on `grab` | income in ER leaks value → partial privacy only |
| C. Client-side fog | not private, purely visual | allowed for UX, **never pitched as privacy** |

Decision gate: if A or B passes the spike with acceptable feel, ship it and pitch it.
Otherwise ship C as a visual effect and remove all privacy claims from README/video.

## 8. Real-time netcode (client)

- **Connections**: one ER RPC + websocket connection (router endpoint from MagicBlock), one
  L1 connection.
- **Subscriptions**: `accountSubscribe` on all `PlayerState`, `Base` and `Room` accounts of
  the room. Decode with the SDK.
- **Local player**: client-side prediction. Input → local move immediately → send `move(x,y)`
  at 10 Hz via session key (fire-and-forget, `skipPreflight`). On rejection (`TooFast`,
  `InWall`, `DoorLocked`) → reconcile to last confirmed position.
- **Remote players**: 100 ms interpolation buffer between received states; extrapolate up
  to 150 ms when packets are late.
- **Exact actions** (`buy`, `grab`, `deposit`, `tag`, `lock`): sent immediately, UI shows a
  pending state until the account update confirms (target < 250 ms).
- **Telemetry**: measure input→echo latency per action; ship p50/p95 to Supabase; shown in a
  debug overlay (`?debug=1`). Used for the "measured latency" claim in the README.

## 9. Art and audio pipeline

Neither of us is an artist, so the pipeline is built to look consistent without one:

- **Rendering**: the arena is drawn in 3D with Three.js: a fixed, tilted camera over the
  same flat 2D world. Game logic, the collision bitmap, movement validation and every
  program instruction stay 2D (x/y in px); 3D is only the view. Boot, Lobby and Results
  are lightweight scenes, the HUD is a DOM overlay. Visual direction ("night shift at the
  creature depot") and tokens live in `apps/web/game/render/palette.ts` and
  `apps/web/app/tokens.css`. Decided after the `/dev/arena3d` proof of concept.
- **World and props**: low-poly geometry built in code from `arena.json`, plus CC0 3D kits
  where useful, in the depot palette. Fonts: Big Shoulders + Atkinson Hyperlegible Next (OFL).
- **Creatures**: 12 original species. Made with a mix of an image model (one fixed style
  prompt + reference sheet) and hand drawing, then cleaned, background-removed and normalised
  to 128×128 (scripted in `assets/pipeline/`). Every sprite reviewed by hand for originality
  (no resemblance to Brainrot or any existing character). In the 3D arena they are
  camera-facing billboards; real 3D models may replace them later.
- **Rarity/mutation**: no extra sprites. Three.js shader materials: tint (gold), crystalline
  (diamond), hue-cycle (rainbow), glow + particles per rarity.
- **Animation**: squash-and-stretch tweens (idle bob, carried wobble) instead of frame
  animation.
- **Audio**: CC0 SFX (Kenney / freesound CC0), one looping music track (CC0). Volume + mute
  in settings.
- **Licences**: `assets/LICENSES.md` lists every external asset and its licence.

## 10. Bots

- Runner: Node + TS, uses the same SDK as the client. Each bot = a keypair funded by the
  treasury + a session key. Hosted on a small always-on VM (Fly.io / Railway / Hetzner).
- Room watcher: subscribes to new `Room` accounts in Lobby; when one is created from the web
  app with "fill with bots", assigns bots to the empty seats within 2 s.
- Brain: perception from decoded accounts → **behaviour state machine** → **A\*** on the
  collision grid → steering → `move` at 10 Hz.
- States: `Shop`, `Deliver`, `Scout`, `Raid`, `Escape`, `Defend`, `Lock`, `Idle`.
- Utility scoring picks the next state (value of target ÷ path length, lock timers,
  own-base threat level).
- Scripted guarantees for the solo judge: a raid on the human's base before 90 s; at least
  one legendary spawn contested by a bot; bots chase the human after the human steals.

## 11. Off-chain services (Supabase)

| Table | Purpose |
|---|---|
| `rooms` | id, created_at, humans, bots, status, winner, commit signatures |
| `results` | per-player net worth, steals, tags, creatures cashed out |
| `telemetry` | latency samples, tx failures by error code |
| `faucet_log` | burner pubkey, amount, ip hash (rate limiting) |

Services in `apps/services`: faucet API (treasury → burner 0.05 devnet SOL, rate-limited),
room watcher (writes rooms/results from onchain events), leaderboard API (all-time + daily).

## 12. Environments

| Env | Program | ER | Web | Bots |
|---|---|---|---|---|
| local | `anchor localnet` + MagicSVM / local ephemeral validator | local | `pnpm dev` | local runner |
| devnet | deployed program id in `.env` | MagicBlock devnet router | Vercel | hosted VM |

Secrets (treasury key, Supabase service key) only in hosting env vars, never in the repo.
