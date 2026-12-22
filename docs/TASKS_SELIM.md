# Tasks — Mehmet Selim Suna

Lane: Anchor program, all MagicBlock integration, TS SDK, web shell + onboarding, marketplace, devnet deploy.

Wave = earliest point the task can start once its dependencies are merged (cross-lane dependencies included). Tasks in the same wave with non-overlapping scope can run in parallel.

## P0

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 1 | S-01 | Monorepo scaffold, CI, env | — | `pnpm install && pnpm build` succeeds on a clean clone; `anchor build` succeeds; CI is green on the PR |
| 2 | S-02 | Fork MagicBlock templates + dev skill | S-01 | Every template in `reference/` builds or has a note explaining why not; `docs/REFERENCE.md` covers all 7 patterns with file references |
| 3 | S-SP1 | Spike: ER movement latency + slot time | S-02 | `docs/spikes/S-SP1.md` with numbers, method, and a recommended max_step and rate limit for `move` |
| 3 | S-SP2 | Spike: VRF inside ER | S-02 | `docs/spikes/S-SP2.md` with delay p50/p95 and the exact working code pattern |
| 3 | S-SP3 | Spike: crank on ER | S-02 | `docs/spikes/S-SP3.md` with tick reliability and max compute per tick |
| 3 | S-SP4 | Spike: mid-session commit + Magic Action Core mint | S-02 | `docs/spikes/S-SP4.md` with explorer links, commit latency, and the code pattern |
| 3 | S-SP5 | Spike: PER access control + latency | S-02 | `docs/spikes/S-SP5.md` with latency numbers, working permission-change code, and an A/B/C verdict with reasoning |

## P1

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 3 | S-03 | Codegen constants.rs from game-config | S-01, B-02, B-03 | `pnpm codegen` is deterministic; program builds with the generated file; CI check for stale codegen works |
| 5 | S-04 | Core accounts + room lifecycle | S-03, G0 | `anchor build` + IDL generated; tests: create room, join 6 players, 7th rejected, duplicate base rejected |
| 6 | S-05 | Delegation, start/end round | S-04 | test: full lifecycle create→join→delegate→start→end→accounts back on L1 with final state |
| 6 | S-07 | TypeScript SDK v1 | S-04 | `pnpm -F sdk build` + unit tests for PDAs/decoders; example script joins a room and prints live snapshots |
| 7 | S-06 | move() with full validation | S-05 | each rejection returns its specific error code; valid path across the map succeeds |
| 8 | S-08 | Session keys (burner + Phantom) | S-06, S-07 | test: gameplay ix with session key succeeds, wrong session key fails; guest flow needs zero wallet pop-ups |
| 8 | S-09 | Program tests for movement | S-06 | `pnpm test:program` green; helpers documented at the top of the file |

## P3

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 10 | S-10 | crank_tick | S-05, G1 | test: 5-minute simulated round, income totals match formula within rounding; bell ends round |
| 11 | S-11 | VRF pre-roll + callback | S-10 | test: 1,000 rolls match the configured distributions within tolerance |
| 11 | S-12 | buy, place, sell_to_bank | S-10 | tests for each check and the bank value formula |

## P4

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 13 | S-13 | grab, deposit, tag, drop | S-12, G2 | tests: steal success, tag in range, tag out of range, non-owner tag rejected, drop rules, full pedestals; commit visible on devnet explorer |
| 14 | S-14 | Locks + insurance | S-13 | tests for lock timing, recharge, door rejection, intruder exit, insurance payout and expiry |
| 15 | S-15 | Steal edge-case test suite | S-14 | `pnpm test:program` green; each case named after the rule it checks |

## P6

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 14 | S-17 | Core collection + cash_out Magic Action | S-13, G4 | devnet: cashed-out creature visible in Phantom with correct attributes and image |

## P7

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 16 | S-20 | Silhouettes onchain (option from S-SP5) | S-SP5, G5 | A/B: a rival outside the base cannot read creature traits; reading works after entering; C: no privacy wording left anywhere |

## P8

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 7 | S-23 | Error handling + reconnect | S-07 | killing the websocket mid-round recovers within 3 s without a page reload |
| 9 | S-22 | Guest onboarding (burner + faucet + session) | S-08, B-24 | fresh browser → in game with bots in ≤ 10 s, zero pop-ups |

## P9

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 16 | S-24 | Devnet deployment | G5 | program id live; init script idempotent |

## P10

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 7 | S-25 | Program security review | B-31 | `docs/reviews/S-25.md` lists findings with severity and file:line; no code changed |
| 15 | S-26 | Cheat tests | S-14 | all cheats rejected with the right error |

## P11

| Wave | ID | Task | Depends on | Done when |
|---|---|---|---|---|
| 19 | S-27 | Final README | G6 | every link works; no AI attribution; no privacy claim unless S-20 shipped A/B |

## Waiting on Barış

- `B-02` Arena map in Tiled + collision exporter → unblocks S-03
- `B-03` game-config.json + TS codegen → unblocks S-03
- `B-24` Faucet API → unblocks S-22
- `B-31` Marketplace program (Anchor, L1 escrow) → unblocks S-25

## Barış is waiting on you

- `B-01` Phaser inside Next.js, scene skeleton needs S-01
- `B-02` Arena map in Tiled + collision exporter needs S-01
- `B-03` game-config.json + TS codegen needs S-01
- `B-04` Netcode spike on SP1 needs S-SP1
- `B-07` Netcode: prediction, reconciliation, interpolation needs S-07, S-08
- `B-08` Supabase project + schema needs S-01
- `B-09` Conveyor + buy/place UX needs S-12
- `B-12` Steal UX needs S-14
- `B-14` Bot runner needs S-07, S-08
- `B-17` NFT images + metadata needs S-17
- `B-18` Silhouette rendering needs S-SP5
- `B-22` Vercel deploy needs S-24
- `B-23` Host bots + services needs S-24
- `B-26` E2E tests (Playwright) needs S-22
- `B-30` Bot seats needs S-04
- `B-31` Marketplace program (Anchor, L1 escrow) needs S-04
- `B-32` Results, My creatures, Market pages needs S-17
