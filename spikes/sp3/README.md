# Spike S-SP3 — Ephemeral Rollup Hydra Crank Reliability & Compute Budget

Standalone Anchor workspace + TypeScript benchmark measuring MagicBlock Ephemeral Rollup (ER) Hydra crank reliability (1 Hz over 5 minutes), explicit cancellation with ephemeral rent refund, account fan-out ceiling, and max compute units (CU) per tick.

## Layout

- `programs/sp3-crank/` — Anchor `1.2.2` program (`ephemeral-rollups-sdk 0.20.1` with `["anchor", "crank"]`, `hydra-api 0.2`) with:
  - `Counter` PDA (`["counter", authority, nonce]`) acting as Hydra crank sponsor and cancel authority
  - `SimBase` PDAs (`["sim_base", counter, base_idx]`) modeling Snatchers' 6-pedestal bases
  - Instructions: `initialize`, `init_sim_base`, `delegate_counter`, `delegate_sim_base`, `schedule_tick`, `tick`, `tick_work`, `cancel_crank`, `undelegate`
- `scripts/local-stack.ts` — launches `mb-stack --cranker` (`@magicblock-labs/ephemeral-validator@2.0.3` + `hydra-cranker@0.2.2`) with an auto-generated, pre-funded local cranker keypair
- `scripts/bench.ts` — runs the 5-minute 1 Hz reliability + cancellation test, account fan-out ceiling probe, and CU binary search (`cu_limit = 0` and `cu_limit = 1_400_000`)
- `results/` — generated JSON reports (gitignored)

## Prerequisites

Run inside WSL (`Ubuntu-24.04`) with the pinned Snatchers toolchain:

- Rust `1.89.0` (`rust-toolchain.toml`)
- Solana CLI (Agave) `3.1.10`
- Anchor CLI `1.2.2`
- Node `24` + `pnpm`

Install dependencies (isolated via `spikes/sp3/pnpm-workspace.yaml`):

```bash
cd spikes/sp3
pnpm install
```

Build the program (pinned to platform-tools `v1.52` / SBPF `v0`):

```bash
cd spikes/sp3
# On a fresh clone without target/deploy/sp3_crank-keypair.json, generate one and update declare_id!/Anchor.toml:
# solana-keygen new --no-bip39-passphrase -o target/deploy/sp3_crank-keypair.json
pnpm run build:program
```

## Local Run (Local Base Validator + Local MagicBlock ER 2.0.3 + Hydra Cranker)

Terminal 1 — start the local stack with `hydra-cranker` enabled:

```bash
cd spikes/sp3
pnpm run stack:local
```

Terminal 2 — deploy and run the full 5-minute reliability + account fan-out + CU binary search:

```bash
cd spikes/sp3
pnpm run bench:local -- --duration 300 --out results/local-5min-full.json
```

Stop `stack:local` in Terminal 1 with `Ctrl+C` when finished.

## Devnet Run (One Command Once Wallet Is Funded)

Ensure `~/.config/solana/id.json` has devnet SOL (one-time program deploy rent + ~0.15 SOL working deposit swept back at teardown):

```bash
cd spikes/sp3 && pnpm run bench:devnet -- --duration 300 --out results/devnet-eu-5min-full.json
```

To target another devnet ER region, pass `--er-rpc`, `--er-ws`, and `--validator`:

```bash
# US devnet ER
cd spikes/sp3 && pnpm run bench:devnet -- \
  --er-rpc https://devnet-us.magicblock.app \
  --er-ws wss://devnet-us.magicblock.app \
  --validator MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd \
  --duration 300 --out results/devnet-us-5min-full.json

# Asia devnet ER
cd spikes/sp3 && pnpm run bench:devnet -- \
  --er-rpc https://devnet-as.magicblock.app \
  --er-ws wss://devnet-as.magicblock.app \
  --validator MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57 \
  --duration 300 --out results/devnet-as-5min-full.json
```

## CLI Flags

| Flag | Default | Description |
| --- | --- | --- |
| `--env` | `local` | Preset (`local` or `devnet`) |
| `--duration` | `300` | Duration of 1 Hz reliability run in seconds |
| `--interval-slots` | auto (`round(1000 / ms_per_slot)`) | Override crank `interval_slots` (`20` local, `100` devnet) |
| `--max-accounts` | `32` | Max `SimBase` PDAs for account fan-out probe |
| `--deploy` | on in `bench:*` | Build & deploy program if not yet on L1 |
| `--skip-reliability` | off | Skip Phase 1 (5-min 1 Hz + cancel) |
| `--skip-accounts` | off | Skip Phase 2 (account fan-out ceiling) |
| `--skip-cu` | off | Skip Phase 3 (CU binary search) |
| `--skip-undelegate` | off | Skip final undelegate check |
| `--out` | `results/sp3-<env>-<timestamp>.json` | Output JSON report path |
