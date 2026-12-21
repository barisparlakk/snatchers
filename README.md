# Snatchers

> **If you carry it home, it's yours. Onchain.**

A real-time multiplayer base-raiding game on Solana, built on MagicBlock Ephemeral Rollups.
Buy creatures off a conveyor, park them on pedestals that earn income, then run into rival
bases and carry theirs home. Ownership flips onchain the moment you cross your own line.

Built for **MagicBlock Solana Blitz v11 ("Play the Market")**.

## Team

| Person | Owns |
|---|---|
| **Barış Parlak** | Game client (Three.js 3D arena), real-time netcode, bots (A* + behaviour state machine), economy simulation, art pipeline, Supabase backend, infra, demo video; Anchor: bot seats + `snatchers-market` program; landing, results, my-creatures and market pages |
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

## Local setup

Tool versions (pinned in `.nvmrc`, `package.json`, `rust-toolchain.toml` and `Anchor.toml`):

| Tool | Version |
|---|---|
| Node | 24 LTS |
| pnpm | 10.34.9 (via `corepack enable`) |
| Rust | 1.89.0 (installed by `rust-toolchain.toml`) |
| Solana CLI (Agave) | 3.1.10 |
| Anchor CLI | 1.2.2 (`avm install 1.2.2 && avm use 1.2.2`) |

```bash
corepack enable
pnpm install
pnpm build          # TS packages + web
pnpm lint           # ESLint
pnpm test           # vitest
pnpm codegen        # game-config.json -> packages/shared/src/constants.ts
pnpm dev            # web app on http://localhost:3000 (game at /play/<room>)

# program (needs Solana + Anchor on PATH)
pnpm build:program  # anchor build --tools-version v1.52 --arch v0
pnpm lint:rust      # cargo fmt --check + clippy
pnpm test:program   # cargo test (no validator needed)
```

`pnpm build:program` pins platform-tools v1.52 and SBPF v0 (the defaults of Agave 3.1.10).
A bare `anchor build` with Anchor 1.2.2 targets platform-tools v1.57 and SBPF v3 instead.

Copy `.env.example` to `.env.local` (web) or `.env` (bots, services) and fill it in.
The program keypair lives in `target/deploy/snatchers-keypair.json` and is never committed.
