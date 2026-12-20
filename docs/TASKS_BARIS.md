# Tasks — Barış Parlak

Lane: game client, netcode, bots, economy sim, art, Supabase, infra, video, plus Anchor: bot seats + the marketplace program, and the landing/results/market pages.

Each task has a self-contained worker brief in `delegation/baris/<ID>.md`. Run them through your T3 Code lead with `delegation/baris/LEAD.md`.

Wave = earliest point the task can start once its dependencies are merged (cross-lane dependencies included). Tasks in the same wave with non-overlapping scope can run in parallel.

## P5

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 3 | [B-13](../delegation/baris/B-13.md) | Economy simulation (Python) | B-03 | claude | `python sim/run.py --rounds 5000` runs in < 2 min; report explains every changed number |
| 6 | [B-30](../delegation/baris/B-30.md) | Bot seats | S-04 | claude | test: only whitelisted keys can take bot seats; humans can still join free seats |
| 9 | [B-14](../delegation/baris/B-14.md) | Bot runner | S-07, S-08, B-30 | claude | 50 bots across 10 rooms send moves stably for 10 min |
| 10 | [B-15](../delegation/baris/B-15.md) | Bot brain (state machine + A*) | B-14, B-02 | claude | bots complete full rounds without getting stuck; bot-only rounds produce steals, tags and locks |
| 11 | [B-16](../delegation/baris/B-16.md) | Room watcher + judge guarantees **→ G4** | B-15, B-08 | claude | Gate G4: solo human gets a full, dramatic room every time |

## P6

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 6 | [B-31](../delegation/baris/B-31.md) | Marketplace program (Anchor, L1 escrow) | S-04 | claude | tests: list→buy transfers asset and SOL; cancel returns asset; buyer≠seller checks |
| 15 | [B-17](../delegation/baris/B-17.md) | NFT images + metadata **→ G5** | B-11, S-17 | claude | Gate G5 with S-17/B-31/B-32 |
| 15 | [B-32](../delegation/baris/B-32.md) | Results, My creatures, Market pages | S-17, B-31 | claude | full flow works on devnet with two wallets |

## P8

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 12 | [B-33](../delegation/baris/B-33.md) | Landing page | G4 | claude | Lighthouse performance ≥ 85 desktop; Play button reaches the game in ≤ 2 clicks |
| 16 | [B-19](../delegation/baris/B-19.md) | Juice + audio + settings | B-12 | claude | each juice item visible in a 2-minute playtest |
| 16 | [B-20](../delegation/baris/B-20.md) | Interactive tutorial | B-12 | claude | a first-time player completes it without reading docs |
| 16 | [B-21](../delegation/baris/B-21.md) | Mobile controls | B-12 | claude | full round playable on a phone |

## P0

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 2 | [B-01](../delegation/baris/B-01.md) | Phaser inside Next.js, scene skeleton | S-01 | claude | `pnpm -F web dev` shows the Boot→Lobby→Game flow; no SSR errors |
| 2 | [B-02](../delegation/baris/B-02.md) | Arena map in Tiled + collision exporter | S-01 | claude | map opens in Tiled; export script deterministic; all coordinates match GAME_DESIGN §3 |
| 2 | [B-03](../delegation/baris/B-03.md) | game-config.json + TS codegen | S-01 | codex | schema validation passes; every table in GAME_DESIGN is represented |
| 4 | [B-04](../delegation/baris/B-04.md) | Netcode spike on SP1 | B-01, S-SP1 | claude | `docs/spikes/B-04.md`: perceived smoothness notes, recommended buffer size, GIF |

## P2

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 2 | [B-08](../delegation/baris/B-08.md) | Supabase project + schema | S-01 | codex | `supabase db reset` applies cleanly; types generated |
| 3 | [B-05](../delegation/baris/B-05.md) | Game scene rendering | B-01, B-02 | claude | 60 fps on a mid laptop with 6 players |
| 4 | [B-06](../delegation/baris/B-06.md) | Input + local movement | B-05, B-03 | claude | walking into walls/locked doors is blocked locally exactly where the program would reject |
| 9 | [B-07](../delegation/baris/B-07.md) | Netcode: prediction, reconciliation, interpolation **→ G1** | B-06, S-07, S-08 | claude | Gate G1 passes: 3 clients move smoothly on devnet ER |

## P3

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 3 | [B-11](../delegation/baris/B-11.md) | Creature art pipeline | B-03 | claude | sprite sheet + preview page showing 12 × 4 rarities × 4 mutation states |
| 10 | [B-10](../delegation/baris/B-10.md) | In-game HUD | B-07 | claude | HUD values match onchain state within one tick |
| 12 | [B-09](../delegation/baris/B-09.md) | Conveyor + buy/place UX **→ G2** | B-07, S-12 | claude | buy→carry→place works end to end on devnet; Gate G2 with S-10/S-11/S-12 |

## P4

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 15 | [B-12](../delegation/baris/B-12.md) | Steal UX **→ G3** | B-09, S-14 | claude | Gate G3: two humans complete raid, tag, lock, insurance and a steal with a working explorer link |

## P7

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 16 | [B-18](../delegation/baris/B-18.md) | Silhouette rendering | S-SP5, B-12 | claude | matches the S-SP5 verdict exactly |

## P9

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 3 | [B-24](../delegation/baris/B-24.md) | Faucet API | B-08 | claude | abuse test: 20 rapid requests → rate-limited after limit |
| 17 | [B-22](../delegation/baris/B-22.md) | Vercel deploy | S-24 | codex | production URL loads; previews work |
| 17 | [B-23](../delegation/baris/B-23.md) | Host bots + services | B-16, S-24 | codex | kill -9 the bot process → back within 30 s |
| 18 | [B-25](../delegation/baris/B-25.md) | Monitoring + dashboards | B-23 | codex | dashboard shows live data from a test round |

## P10

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 12 | [B-28](../delegation/baris/B-28.md) | Balance pass **→ G6** | B-13, B-16 | claude | `sim/balance-pass.md`; Gate G6 together with S-25/S-26/B-26/B-27 |
| 17 | [B-26](../delegation/baris/B-26.md) | E2E tests (Playwright) | S-22, B-20 | codex | passes 5 runs in a row against devnet |
| 18 | [B-27](../delegation/baris/B-27.md) | Load test | B-23 | codex | `docs/reviews/B-27.md` with results and any limits found |

## P11

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 19 | [B-29](../delegation/baris/B-29.md) | Demo video | G6 | claude | video matches the script beat by beat |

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
