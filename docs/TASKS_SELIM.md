# Tasks — Mehmet Selim Suna

Lane: Anchor program, all MagicBlock integration, TS SDK, web shell + onboarding, marketplace, devnet deploy.

Each task has a self-contained worker brief in `delegation/selim/<ID>.md`. Run them through your T3 Code lead with `delegation/selim/LEAD.md`.

Wave = earliest point the task can start once its dependencies are merged (cross-lane dependencies included). Tasks in the same wave with non-overlapping scope can run in parallel.

## P0

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 1 | [S-01](../delegation/selim/S-01.md) | Monorepo scaffold, CI, env | — | claude | `pnpm install && pnpm build` succeeds on a clean clone; `anchor build` succeeds; CI is green on the PR |
| 2 | [S-02](../delegation/selim/S-02.md) | Fork MagicBlock templates + dev skill | S-01 | claude | Every template in `reference/` builds or has a note explaining why not; `docs/REFERENCE.md` covers all 7 patterns with file references |
| 3 | [S-SP1](../delegation/selim/S-SP1.md) | Spike: ER movement latency + slot time | S-02 | claude | `docs/spikes/S-SP1.md` with numbers, method, and a recommended max_step and rate limit for `move` |
| 3 | [S-SP2](../delegation/selim/S-SP2.md) | Spike: VRF inside ER | S-02 | claude | `docs/spikes/S-SP2.md` with delay p50/p95 and the exact working code pattern |
| 3 | [S-SP3](../delegation/selim/S-SP3.md) | Spike: crank on ER | S-02 | claude | `docs/spikes/S-SP3.md` with tick reliability and max compute per tick |
| 3 | [S-SP4](../delegation/selim/S-SP4.md) | Spike: mid-session commit + Magic Action Core mint | S-02 | claude | `docs/spikes/S-SP4.md` with explorer links, commit latency, and the code pattern |
| 3 | [S-SP5](../delegation/selim/S-SP5.md) | Spike: PER access control + latency | S-02 | claude | `docs/spikes/S-SP5.md` with latency numbers, working permission-change code, and an A/B/C verdict with reasoning |

## P1

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 3 | [S-03](../delegation/selim/S-03.md) | Codegen constants.rs from game-config | S-01, B-02, B-03 | codex | `pnpm codegen` is deterministic; program builds with the generated file; CI check for stale codegen works |
| 5 | [S-04](../delegation/selim/S-04.md) | Core accounts + room lifecycle | S-03, G0 | claude | `anchor build` + IDL generated; tests: create room, join 6 players, 7th rejected, duplicate base rejected |
| 6 | [S-05](../delegation/selim/S-05.md) | Delegation, start/end round | S-04 | claude | test: full lifecycle create→join→delegate→start→end→accounts back on L1 with final state |
| 6 | [S-07](../delegation/selim/S-07.md) | TypeScript SDK v1 | S-04 | claude | `pnpm -F sdk build` + unit tests for PDAs/decoders; example script joins a room and prints live snapshots |
| 7 | [S-06](../delegation/selim/S-06.md) | move() with full validation | S-05 | claude | each rejection returns its specific error code; valid path across the map succeeds |
| 8 | [S-08](../delegation/selim/S-08.md) | Session keys (burner + Phantom) | S-06, S-07 | claude | test: gameplay ix with session key succeeds, wrong session key fails; guest flow needs zero wallet pop-ups |
| 8 | [S-09](../delegation/selim/S-09.md) | Program tests for movement | S-06 | codex | `pnpm test:program` green; helpers documented at the top of the file |

## P3

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 10 | [S-10](../delegation/selim/S-10.md) | crank_tick | S-05, G1 | claude | test: 5-minute simulated round, income totals match formula within rounding; bell ends round |
| 11 | [S-11](../delegation/selim/S-11.md) | VRF pre-roll + callback | S-10 | claude | test: 1,000 rolls match the configured distributions within tolerance |
| 11 | [S-12](../delegation/selim/S-12.md) | buy, place, sell_to_bank | S-10 | claude | tests for each check and the bank value formula |

## P4

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 13 | [S-13](../delegation/selim/S-13.md) | grab, deposit, tag, drop | S-12, G2 | claude | tests: steal success, tag in range, tag out of range, non-owner tag rejected, drop rules, full pedestals; commit visible on devnet explorer |
| 14 | [S-14](../delegation/selim/S-14.md) | Locks + insurance | S-13 | claude | tests for lock timing, recharge, door rejection, intruder exit, insurance payout and expiry |
| 15 | [S-15](../delegation/selim/S-15.md) | Steal edge-case test suite | S-14 | codex | `pnpm test:program` green; each case named after the rule it checks |

## P6

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 14 | [S-17](../delegation/selim/S-17.md) | Core collection + cash_out Magic Action | S-13, G4 | claude | devnet: cashed-out creature visible in Phantom with correct attributes and image |

## P7

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 16 | [S-20](../delegation/selim/S-20.md) | Silhouettes onchain (option from S-SP5) | S-SP5, G5 | claude | A/B: a rival outside the base cannot read creature traits; reading works after entering; C: no privacy wording left anywhere |

## P8

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 7 | [S-23](../delegation/selim/S-23.md) | Error handling + reconnect | S-07 | claude | killing the websocket mid-round recovers within 3 s without a page reload |
| 9 | [S-22](../delegation/selim/S-22.md) | Guest onboarding (burner + faucet + session) | S-08, B-24 | claude | fresh browser → in game with bots in ≤ 10 s, zero pop-ups |

## P9

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 16 | [S-24](../delegation/selim/S-24.md) | Devnet deployment | G5 | claude | program id live; init script idempotent |

## P10

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 7 | [S-25](../delegation/selim/S-25.md) | Program security review | B-31 | codex (read-only reviewer) | `docs/reviews/S-25.md` lists findings with severity and file:line; no code changed |
| 15 | [S-26](../delegation/selim/S-26.md) | Cheat tests | S-14 | codex | all cheats rejected with the right error |

## P11

| Wave | ID | Task | Depends on | Agent | Done when |
|---|---|---|---|---|---|
| 19 | [S-27](../delegation/selim/S-27.md) | Final README | G6 | claude | every link works; no AI attribution; no privacy claim unless S-20 shipped A/B |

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
