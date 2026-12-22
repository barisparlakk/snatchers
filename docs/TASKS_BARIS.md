# Tasks — Barış Parlak

Lane: game client, netcode, bots, economy sim, art, Supabase, infra, video, plus Anchor: bot seats + the marketplace program, and the landing/results/market pages.

Wave = earliest point the task can start once its dependencies are merged (cross-lane dependencies included). Tasks in the same wave with non-overlapping scope can run in parallel.

## P5

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 3 | B-13 | Economy simulation (Python) | B-03 | `python sim/run.py --rounds 5000` runs in < 2 min; report explains every changed number |
| 6 | B-30 | Bot seats | S-04 | test: only whitelisted keys can take bot seats; humans can still join free seats |
| 9 | B-14 | Bot runner | S-07, S-08, B-30 | 50 bots across 10 rooms send moves stably for 10 min |
| 10 | B-15 | Bot brain (state machine + A*) | B-14, B-02 | bots complete full rounds without getting stuck; bot-only rounds produce steals, tags and locks |
| 11 | B-16 | Room watcher + judge guarantees **→ G4** | B-15, B-08 | Gate G4: solo human gets a full, dramatic room every time |

## P6

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 6 | B-31 | Marketplace program (Anchor, L1 escrow) | S-04 | tests: list→buy transfers asset and SOL; cancel returns asset; buyer≠seller checks |
| 15 | B-17 | NFT images + metadata **→ G5** | B-11, S-17 | Gate G5 with S-17/B-31/B-32 |
| 15 | B-32 | Results, My creatures, Market pages | S-17, B-31 | full flow works on devnet with two wallets |

## P8

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 12 | B-33 | Landing page | G4 | Lighthouse performance ≥ 85 desktop; Play button reaches the game in ≤ 2 clicks |
| 16 | B-19 | Juice + audio + settings | B-12 | each juice item visible in a 2-minute playtest |
| 16 | B-20 | Interactive tutorial | B-12 | a first-time player completes it without reading docs |
| 16 | B-21 | Mobile controls | B-12 | full round playable on a phone |

## P0

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 2 | B-01 | Phaser inside Next.js, scene skeleton | S-01 | `pnpm -F web dev` shows the Boot→Lobby→Game flow; no SSR errors |
| 2 | B-02 | Arena map in Tiled + collision exporter | S-01 | map opens in Tiled; export script deterministic; all coordinates match GAME_DESIGN §3 |
| 2 | B-03 | game-config.json + TS codegen | S-01 | schema validation passes; every table in GAME_DESIGN is represented |
| 4 | B-04 | Netcode spike on SP1 | B-01, S-SP1 | `docs/spikes/B-04.md`: perceived smoothness notes, recommended buffer size, GIF |

## P2

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 2 | B-08 | Supabase project + schema | S-01 | `supabase db reset` applies cleanly; types generated |
| 3 | B-05 | Game scene rendering | B-01, B-02 | 60 fps on a mid laptop with 6 players |
| 4 | B-06 | Input + local movement | B-05, B-03 | walking into walls/locked doors is blocked locally exactly where the program would reject |
| 9 | B-07 | Netcode: prediction, reconciliation, interpolation **→ G1** | B-06, S-07, S-08 | Gate G1 passes: 3 clients move smoothly on devnet ER |

## P3

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 3 | B-11 | Creature art pipeline | B-03 | sprite sheet + preview page showing 12 × 4 rarities × 4 mutation states |
| 10 | B-10 | In-game HUD | B-07 | HUD values match onchain state within one tick |
| 12 | B-09 | Conveyor + buy/place UX **→ G2** | B-07, S-12 | buy→carry→place works end to end on devnet; Gate G2 with S-10/S-11/S-12 |

## P4

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 15 | B-12 | Steal UX **→ G3** | B-09, S-14 | Gate G3: two humans complete raid, tag, lock, insurance and a steal with a working explorer link |

## P7

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 16 | B-18 | Silhouette rendering | S-SP5, B-12 | matches the S-SP5 verdict exactly |

## P9

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 3 | B-24 | Faucet API | B-08 | abuse test: 20 rapid requests → rate-limited after limit |
| 17 | B-22 | Vercel deploy | S-24 | production URL loads; previews work |
| 17 | B-23 | Host bots + services | B-16, S-24 | kill -9 the bot process → back within 30 s |
| 18 | B-25 | Monitoring + dashboards | B-23 | dashboard shows live data from a test round |

## P10

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 12 | B-28 | Balance pass **→ G6** | B-13, B-16 | `sim/balance-pass.md`; Gate G6 together with S-25/S-26/B-26/B-27 |
| 17 | B-26 | E2E tests (Playwright) | S-22, B-20 | passes 5 runs in a row against devnet |
| 18 | B-27 | Load test | B-23 | `docs/reviews/B-27.md` with results and any limits found |

## P11

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 19 | B-29 | Demo video | G6 | video matches the script beat by beat |

## Waiting on Selim

- `S-01` Monorepo scaffold, CI, env → unblocks B-01, B-02, B-03, B-08
- `S-04` Core accounts + room lifecycle → unblocks B-30, B-31
- `S-07` TypeScript SDK v1 → unblocks B-07, B-14
- `S-08` Session keys (burner + Phantom) → unblocks B-07, B-14
- `S-12` buy, place, sell_to_bank → unblocks B-09
- `S-14` Locks + insurance → unblocks B-12
- `S-17` Core collection + cash_out Magic Action → unblocks B-32, B-17
- `S-22` Guest onboarding (burner + faucet + session) → unblocks B-26
- `S-24` Devnet deployment → unblocks B-22, B-23
- `S-SP1` Spike: ER movement latency + slot time → unblocks B-04
- `S-SP5` Spike: PER access control + latency → unblocks B-18

## Selim is waiting on you

- `S-03` Codegen constants.rs from game-config needs B-02, B-03
- `S-22` Guest onboarding (burner + faucet + session) needs B-24
- `S-25` Program security review needs B-31
