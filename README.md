# Snatchers

> **If you carry it home, it's yours. Onchain.**

A real-time multiplayer base-raiding game on Solana, built on MagicBlock Ephemeral Rollups.
Buy creatures off a conveyor, park them on pedestals that earn income, then run into rival
bases and carry theirs home. Ownership flips onchain the moment you cross your own line.

Built for **MagicBlock Solana Blitz v11 ("Play the Market")**.

## Team

| Person | Owns |
|---|---|
| **Barış Parlak** | Game client (Phaser), real-time netcode, bots (A* + behaviour state machine), economy simulation, art pipeline, Supabase backend, infra, demo video; Anchor: bot seats + `snatchers-market` program; landing, results, my-creatures and market pages |
| **Mehmet Selim Suna** | Game Anchor program, all MagicBlock integration (ER, VRF, crank, session keys, Magic Actions, PER), TypeScript SDK, wallet/burner onboarding, error handling, devnet deployment, security review |

## Docs

| File | What's in it |
|---|---|
| [`docs/PIPELINE.md`](docs/PIPELINE.md) | End-to-end build pipeline: phases, milestones, integration gates, dependency graph |
| [`docs/GAME_DESIGN.md`](docs/GAME_DESIGN.md) | Full rules, map, numbers, economy, creatures, bots' intent |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Repo layout, onchain accounts and instructions, ER/PER/VRF/crank flows, netcode, bots, data |
| [`docs/TASKS_BARIS.md`](docs/TASKS_BARIS.md) | Barış's task list with IDs, dependencies, acceptance criteria |
| [`docs/TASKS_SELIM.md`](docs/TASKS_SELIM.md) | Selim's task list with IDs, dependencies, acceptance criteria |
| [`docs/DEMO_AND_SUBMISSION.md`](docs/DEMO_AND_SUBMISSION.md) | Judge flow, video script, submission checklist |
| [`delegation/`](delegation/README.md) | T3 Code lead prompts + one self-contained worker brief per task |

## MagicBlock pieces and their jobs

| Piece | Job in Snatchers |
|---|---|
| Ephemeral Rollup (ER) | All gameplay state: movement, buying, grabbing, tagging, depositing |
| Crank (scheduled tasks) | Conveyor spawns, income settlement, lock timers, round bell |
| VRF | Rarity + mutation roll for every conveyor spawn |
| Session keys | No wallet pop-ups during play |
| Magic Actions | Commit ownership flips to Solana on every completed steal; mint Metaplex Core NFT on cash-out |
| Private ER (PER) | Silhouettes: rivals can't see what's on your pedestals until they step inside (gated module) |
