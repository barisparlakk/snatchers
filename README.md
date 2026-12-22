# Snatchers

> **If you carry it home, it's yours. Onchain.**

**[Play it now](https://playsnatchers.vercel.app)** on Solana devnet. Press "Play as guest": no wallet, no sign-up, works on a phone.

A real-time multiplayer raiding game on Solana. Up to six players share one arena for five minutes.
Buy creatures off a conveyor and park them on your pedestals, where they earn cash every second.
Then run into a rival's base, grab one of theirs and carry it home. When you cross your own door
line, the creature is yours, and Solana shows it a second or two later.

Built for **MagicBlock Solana Blitz v11 ("Play the Market")**. There is no game server: every step,
purchase, tag and steal is a transaction on a MagicBlock Ephemeral Rollup.

## How a round works

1. **Join.** A guest gets a burner wallet, some devnet SOL and a session key. No wallet pop-ups. Play against bots right away, or keep the room open and send friends the link.
2. **Buy.** Creatures ride the belt from the center to both ends. VRF rolls each one's species, rarity and mutation.
3. **Earn.** A creature on a pedestal pays its owner every second until the bell.
4. **Steal.** Enter a base, grab a creature, get home. The owner can tag the thief on the way: the creature goes back and the thief is stunned.
5. **Defend.** Lock your door, or insure a pedestal.
6. **Keep.** After the bell, turn your creatures into Metaplex Core NFTs. The [market](https://playsnatchers.vercel.app/market) is its own program on devnet: list one for SOL, or buy one from another player.

## How each MagicBlock piece is used

| Piece | What it does here | Code |
|---|---|---|
| Ephemeral Rollup | Holds the room, six players and six bases for the whole round. Movement, purchases, tags and steals run here without fees. | [`delegate.rs`](programs/snatchers/src/instructions/delegate.rs), [`move_player.rs`](programs/snatchers/src/instructions/move_player.rs), [`raid.rs`](programs/snatchers/src/instructions/raid.rs) |
| Commits to Solana | A completed steal commits the thief's and the victim's base to Solana while the round goes on, for the first ten steals of each base. The end of the round returns all accounts. | [`deposit.rs`](programs/snatchers/src/instructions/deposit.rs), [`end_round.rs`](programs/snatchers/src/instructions/end_round.rs) |
| Hydra crank | Ticks once a second: belt, income and the final bell. The room pays for its own crank and closes it when the round ends. | [`crank_tick.rs`](programs/snatchers/src/instructions/crank_tick.rs) |
| VRF | Rolls every creature on the belt. Without an answer the belt waits. It never falls back to a weaker source. | [`vrf.rs`](programs/snatchers/src/instructions/vrf.rs) |
| Session keys | Sign every action in a round, so the wallet signs once. | [`session/`](packages/sdk/src/session), [`onboarding/`](apps/web/lib/onboarding) |

```mermaid
flowchart LR
  subgraph clients [Clients]
    web[Browser game<br/>burner wallet + session key]
    bots[Bot runner]
  end
  subgraph er [MagicBlock Ephemeral Rollup]
    room[Room · 6 players · 6 bases]
    crank[Hydra crank<br/>1 tick per second]
    vrf[VRF oracle]
  end
  subgraph l1 [Solana devnet]
    base[Room and bases]
    nft[Metaplex Core NFTs]
    market[snatchers-market]
  end
  web -- "moves at 10 Hz, buy, grab, tag" --> room
  bots -- same instructions --> room
  room -- WebSocket updates --> web
  crank --> room
  vrf -- creature rolls --> room
  base -- delegate --> room
  room -- "commit the first 10 steals per base, return all at the bell" --> base
  base -- cash_out --> nft
  nft -. list, buy .-> market
```

## Live on devnet

| | |
|---|---|
| Game program | [`DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry`](https://explorer.solana.com/address/DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry?cluster=devnet) |
| Market program | [`6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867`](https://explorer.solana.com/address/6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867?cluster=devnet) |
| Steal committed to Solana | [`4B9PmQXR…AbWx5N`](https://explorer.solana.com/tx/4B9PmQXRfyR11NbUFReufA4rbXBran2BGMGr33emqMvY7tzNVj46VERRaktscodQtdu972fau4dwHQk7UjAbWx5N?cluster=devnet) |
| A steal on the rollup | [`4eZnMM2F…GQc79Q`](https://explorer.solana.com/tx/4eZnMM2FwbSF8whwaTT69insbXRdbMFN9dBcgjhJau73vfLcznc2qq7V6bHJyYpbr2CPSgtT1vTDg34XXHGQc79Q?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| Crank tick | [`55PZ9oMY…L4SvMT`](https://explorer.solana.com/tx/55PZ9oMYL2iud6sw6NneLU6941vcZ4L9JZCz9aTuA6nhrW35GpLAfMJ7EDyAtSAuzwtxYgBKhWnyAjheT9L4SvMT?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| VRF callback | [`en7rQjKC…wPLcPF`](https://explorer.solana.com/tx/en7rQjKC5qZqdTxfxhA4DQvCgAxLACyp7PVyRritbthbu23J4hy7MytUvYnP7sZC3uvbawsfRRtpgDdnfwPLcPF?cluster=custom&customUrl=https%3A%2F%2Fdevnet-eu.magicblock.app) |
| Cash-out as NFT | [`3VGsuVBP…pCQ4Xd`](https://explorer.solana.com/tx/3VGsuVBPV7r2Zb5RrF6XkMaDf1jyHUHA1HGQkbTdgyYyecZKpJwnNzWUAxpYpcDgN3voutpf9Zy1dPKNgPpCQ4Xd?cluster=devnet) |
| Creature sold on the market | [`jgjZ4SEf…2VVY7H`](https://explorer.solana.com/tx/jgjZ4SEfdMV1v1aUiaLhQmmq82GYA8WcGxSqgexQcNu5YHvxg6DrGYBep3NgAyPb8Q25p2ZrB63KYMLwF2VVY7H?cluster=devnet) |

The [devnet log](docs/devnet-logs.md) goes through one full round: 8,522 transactions on the rollup and 26 on Solana in five minutes.

## Measured on devnet

| From Turkey to the EU rollup | |
|---|---|
| Move sent until the new position arrives | 94 ms median, 112 ms at the 95th percentile |
| Steal until its commit is visible on Solana | 1 to 2 s |
| Bell until the room is settled on Solana | 6 s |

## Team

| Person | Owns |
|---|---|
| **Barış Parlak** | Game client (Three.js 3D arena), bots (A* + behaviour state machine), economy simulation, art pipeline, Supabase backend, infra, demo video; Anchor: bot seats + `snatchers-market` program; landing, results, my-creatures and market pages |
| **Mehmet Selim Suna** | Game Anchor program, all MagicBlock integration (ER, VRF, crank, session keys), TypeScript SDK, real-time netcode, wallet/burner onboarding, error handling, devnet deployment, security review |

## Docs

| File | What's in it |
|---|---|
| [`docs/PIPELINE.md`](docs/PIPELINE.md) | End-to-end build pipeline: phases, milestones, integration gates, dependency graph |
| [`docs/GAME_DESIGN.md`](docs/GAME_DESIGN.md) | Full rules, map, numbers, economy, creatures, bots' intent |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Repo layout, onchain accounts and instructions, ER/PER/VRF/crank flows, netcode, bots, data |
| [`docs/TASKS_BARIS.md`](docs/TASKS_BARIS.md) | Barış's task list with IDs, dependencies, acceptance criteria |
| [`docs/TASKS_SELIM.md`](docs/TASKS_SELIM.md) | Selim's task list with IDs, dependencies, acceptance criteria |
| [`docs/DEMO_AND_SUBMISSION.md`](docs/DEMO_AND_SUBMISSION.md) | Judge flow, video script, submission checklist |
| [`docs/HOSTING.md`](docs/HOSTING.md) | How to host the web app and the faucet, and what to set after the first deploy |
| [`delegation/`](delegation/README.md) | T3 Code lead prompts + one self-contained worker brief per task |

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
