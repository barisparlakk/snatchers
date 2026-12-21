# Snatchers — End-to-End Pipeline

Nothing is cut. Every phase below ships. Work runs in **two parallel lanes** (Barış = client,
bots, infra, pages, bot-seat + marketplace Anchor code; Selim = game program, MagicBlock, SDK, onboarding) that meet at **integration gates**.
Task IDs refer to `TASKS_BARIS.md` (B-xx) and `TASKS_SELIM.md` (S-xx).

## Overview

```
P0 Setup + spikes ──► G0 ──► P1 Program core ─┐
                             P2 Client + map ──┴► G1 "dots move" ─► P3 Economy ─► G2 "economy loop"
  ─► P4 Steal loop ─► G3 "steal loop" ─► P5 Bots ─► G4 "full room"
  ─► P6 Ownership out ─► G5 "assets on Solana" ─► P7 Silhouettes (gated)
  ─► P8 Polish ─► P9 Infra + deploy ─► P10 QA + balance ─► G6 "judge-ready"
  ─► P11 Demo + submission ─► G7 "submitted"
```

---

## P0 — Setup and de-risking spikes

Goal: every risky MagicBlock assumption is proven with a tiny throwaway program before any
real code depends on it.

| ID | Owner | Work |
|---|---|---|
| S-01 | Selim | Monorepo, Anchor workspace, pnpm, CI (build + test), devnet keys, `.env.example` |
| S-02 | Selim | Install `magicblock-dev-skill`, fork templates: Crank Counter, Session Keys, Magic Actions, Gachapon (Core mint + VRF), Gasless Starter, Rock Paper Scissor (PER) |
| S-SP1 | Selim | **Spike: ER movement.** Delegate one account, send `move` at 10 Hz from 2 clients, measure echo latency p50/p95, measure ER slot time |
| S-SP2 | Selim | **Spike: VRF on ER.** Request + callback inside a delegated program; measure callback delay |
| S-SP3 | Selim | **Spike: crank on ER.** 1 s scheduled task mutating a delegated account for 5 min |
| S-SP4 | Selim | **Spike: commit + Magic Action.** Commit a delegated account mid-session, then mint a Core NFT via Magic Action on commit |
| S-SP5 | Selim | **Spike: PER access control.** Change read permission of an account mid-session; measure PER round trip (decides Silhouettes option A/B/C) |
| B-01 | Barış | Phaser 3 + Vite inside the Next.js app, scene skeleton (Boot, Lobby, Game, Results) |
| B-02 | Barış | Map in Tiled (plaza, belt, 6 bases, doors, pedestals); collision bitmap exporter |
| B-03 | Barış | `packages/shared/game-config.json` with every number from GAME_DESIGN; codegen to TS (Selim adds Rust target in S-03) |
| B-04 | Barış | Spike: Phaser client sends fake positions at 10 Hz through S-SP1's program; interpolation prototype |

**Gate G0 (both):** spike results written into `docs/SPIKES.md` (latency numbers, slot time,
VRF delay, PER verdict). ARCHITECTURE.md updated where reality differs. **Account layout and
instruction signatures frozen as v1** → Selim publishes IDL v1.

---

## P1 — Program core (Selim) ∥ P2 — Client core (Barış)

| ID | Owner | Work |
|---|---|---|
| S-03 | Selim | Codegen `constants.rs` from `game-config.json` (+ collision bitmap) |
| S-04 | Selim | Accounts: Config, Room, PlayerState, Base; `init_config`, `create_room`, `join_room` |
| S-05 | Selim | Delegation instructions + commit/undelegate; `start_round`, `end_round` skeleton |
| S-06 | Selim | `move` with all validation (step, rate limit, wall bitmap, locked door, stun) |
| S-07 | Selim | TS SDK v1: PDAs, tx builders, ER/L1 connections, account decoders, subscriptions |
| S-08 | Selim | Session keys: create on join (burner or Phantom), all ER ix accept session signer |
| S-09 | Selim | Program tests (MagicSVM / local ER) for every `move` rejection case |
| B-05 | Barış | Game scene: tilemap render, camera follow, player sprites, name tags |
| B-06 | Barış | Input (keyboard), local movement with collision mirroring the bitmap |
| B-07 | Barış | Netcode: prediction + reconciliation, remote interpolation/extrapolation, debug overlay |
| B-08 | Barış | Supabase project + schema (rooms, results, telemetry, faucet_log) |

**Gate G1 — "dots move":** two browsers + one scripted client in the same room on devnet ER;
everyone sees everyone move smoothly; illegal moves rejected and reconciled; latency overlay
shows p50/p95.

---

## P3 — Economy

| ID | Owner | Work |
|---|---|---|
| S-10 | Selim | `crank_tick`: conveyor spawn/expire, income settlement, timers, bell |
| S-11 | Selim | VRF pre-roll + `vrf_callback` (species, rarity, mutation) |
| S-12 | Selim | `buy`, `place`, `sell_to_bank` |
| B-09 | Barış | Conveyor rendering (belt animation, price tags, rarity glow), buy/place interactions |
| B-10 | Barış | HUD (DOM overlay): cash, income/s, net worth, round timer, pedestal slots |
| B-11 | Barış | Creature art pipeline (see ARCHITECTURE §9): 12 species sprites + rarity/mutation shaders |

**Gate G2 — "economy loop":** buy from belt → carry home → place → income ticks up; legendary
spawn visibly announced; bell ends the round at 5:00.

---

## P4 — Steal loop

| ID | Owner | Work |
|---|---|---|
| S-13 | Selim | `grab`, `deposit` (stolen → transfer + commit both bases), `tag`, `drop` |
| S-14 | Selim | `lock_door`, door collision for locked bases, `buy_insurance` + payout on steal |
| S-15 | Selim | Program tests for every steal edge case (tag at line, full pedestals, lock while inside, insurance payout, drop rules) |
| B-12 | Barış | Steal UX: carrier visuals, carry speed, red alerts + thief arrow, tag freeze-frame, lock rings, insurance UI, explorer toast on steal |

**Gate G3 — "steal loop":** two humans can buy, raid, tag, lock, insure, and complete a
steal; each completed steal shows a working Solana explorer link to the commit.

---

## P5 — Bots

| ID | Owner | Work |
|---|---|---|
| B-13 | Barış | Python economy simulation: Monte-Carlo rounds with simple agents → tune prices, incomes, lock timings, insurance; outputs updated `game-config.json` + charts |
| B-14 | Barış | Bot runner: keypair pool, funding from treasury, session keys, SDK usage |
| B-15 | Barış | Bot brain: perception → utility-scored state machine → A* → steering; difficulty levels |
| B-16 | Barış | Room watcher: fill empty seats within 2 s; scripted judge guarantees (raid < 90 s, contested legendary, chase after human steals) |
| B-30 | Barış | Anchor: "create room with bots" flag + `assign_bot` instruction (whitelisted bot authority) + SDK helper |

**Gate G4 — "full room":** one human opens the site, clicks Play, and gets a full 4–6 seat
room with bots that shop, raid, defend, lock, and occasionally lose.

---

## P6 — Ownership out

| ID | Owner | Work |
|---|---|---|
| S-17 | Selim | Core collection; `cash_out` Magic Action minting Core NFTs with attributes |
| B-31 | Barış | Anchor: separate `snatchers-market` program — `list`, `buy_listing`, `cancel_listing` (PDA escrow), SDK client |
| B-32 | Barış | Web pages: `/results/[room]` (ranking + per-creature choice), `/me` (my creatures), `/market` |
| B-17 | Barış | NFT metadata + image hosting: render each creature with its mutation/rarity to PNG, upload, JSON metadata |

**Gate G5 — "assets on Solana":** after a round, a player cashes out a stolen legendary, sees
it in Phantom (devnet), lists it, and a second wallet buys it.

---

## P7 — Silhouettes (gated by S-SP5)

| ID | Owner | Work |
|---|---|---|
| S-20 | Selim | Implement the option chosen at G0 (A: room on PER with access control on enter/exit; B: sealed traits revealed on grab) |
| B-18 | Barış | Silhouette rendering, reveal animation on entering a base, scouting UI |

If S-SP5 chose option C: B-18 ships as a visual effect only, S-20 is replaced by removing all
privacy wording from docs and pitch (S-20b).

---

## P8 — Polish

| ID | Owner | Work |
|---|---|---|
| B-19 | Barış | Juice list (GAME_DESIGN §14), audio, music, settings (volume, difficulty) |
| B-20 | Barış | 15-second interactive tutorial overlay (move → buy → place → steal) |
| B-21 | Barış | Mobile: virtual joystick + 3 buttons, responsive canvas |
| B-33 | Barış | Landing page `/`: hook line, Play-as-guest button, Connect wallet, live rooms, leaderboard |
| S-22 | Selim | Onboarding: burner generation, faucet call, session key creation — zero pop-ups for guests |
| S-23 | Selim | Error handling: friendly messages per program error, retry + RPC fallback, reconnect on websocket drop |

---

## P9 — Infra and deployment

| ID | Owner | Work |
|---|---|---|
| S-24 | Selim | Deploy program to devnet, verify build, init Config + collection, publish program id |
| B-22 | Barış | Vercel deploy for web; env vars; custom domain (snatchers.*) |
| B-23 | Barış | Bot runner + services on an always-on VM; health checks, auto-restart, logs |
| B-24 | Barış | Faucet API (treasury → burner), rate limiting, treasury balance alert |
| B-25 | Barış | Monitoring: uptime check on site + bots, Supabase dashboards (rooms/day, latency p95, tx error rates) |

---

## P10 — QA, load and balance

| ID | Owner | Work |
|---|---|---|
| B-26 | Barış | Playwright e2e: guest lands → plays full round → cashes out |
| B-27 | Barış | Load test: 5 rooms × 6 bots concurrently for 15 min; record latency + failures |
| B-28 | Barış | Balance pass: 10 full rounds human vs bots; adjust config; re-run sim |
| S-25 | Selim | Security review of the program: signer checks, PDA seeds, overflow, session-key scope, crank-only ix, marketplace escrow |
| S-26 | Selim | Cheat tests: speed hack, teleport, wall clip, tag out of range, grab from locked base, double-deposit |
| BOTH | — | Cross-play test: each person plays on the other's machine with fresh browser (no cached keys) |

**Gate G6 — "judge-ready":** a stranger opens the URL on a fresh browser, plays a full round
alone with no instructions, gets raided in the first 90 s, completes a steal, sees the
explorer link, cashes out an NFT. Zero console errors. p95 echo latency documented.

---

## P11 — Demo and submission

See `DEMO_AND_SUBMISSION.md`.

| ID | Owner | Work |
|---|---|---|
| B-29 | Barış | 60–90 s video (script in DEMO doc), captions, music |
| S-27 | Selim | README final: pitch, how each MagicBlock piece is used, architecture diagram, program id, explorer links, measured latency, how to run locally |
| BOTH | — | Devnet logs bundle (sample steal commits, cash-out mints, crank txs), submission form, X thread, tag MagicBlock |

**Gate G7 — "submitted".**

---

## Integration contract between the lanes

| Artifact | Producer | Consumer | Versioning |
|---|---|---|---|
| `game-config.json` | Barış (B-03, B-13) | Selim (S-03 codegen) | any change → PR, both review; codegen runs in CI |
| IDL + `packages/sdk` | Selim | Barış (client, bots, services) | semver; v1 frozen at G0; breaking change needs a note in `docs/CHANGELOG.md` |
| Collision bitmap | Barış (B-02) | Selim (S-03) | regenerated by script, committed |
| Error codes | Selim | Barış (UI + bot learning) | enum order never changes, only appended |

## Working rules

- `main` is always deployable; work on short feature branches, PR into `main`.
- Each gate is demoed live by both people before moving on.
- Any spike result that breaks this plan → update ARCHITECTURE.md first.
- No AI attribution in commits, PRs or files.
