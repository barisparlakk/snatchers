# Spike S-SP1 — Ephemeral Rollup Movement Latency & Slot Time

Standalone Anchor workspace + TypeScript benchmark measuring MagicBlock Ephemeral Rollup (ER) movement latency (`send -> WebSocket echo`), transaction failure rate, and ER slot time (`slots/sec`) with 2–3 concurrent clients sending `move_pos(x, y)` at 10 Hz using MagicBlock Session Keys (`SessionTokenV2`).

## Layout

- `programs/sp1-pos/` — Anchor `1.2.2` program (`ephemeral-rollups-sdk 0.20.1`, `session-keys 3.1.1`) with one delegated `Pos { authority, x, y, seq, last_slot }` PDA per client (`["pos", authority]`) and `initialize`, `delegate`, `move_pos`, `undelegate`.
- `scripts/bench.ts` — configurable TypeScript benchmark runner (local or devnet).
- `results/` — generated JSON benchmark reports (gitignored).

## Prerequisites

Run inside WSL (`Ubuntu-24.04`) with the pinned Snatchers toolchain:

- Rust `1.89.0` (`rust-toolchain.toml`)
- Solana CLI (Agave) `3.1.10`
- Anchor CLI `1.2.2`
- Node `24` + `pnpm 12`

Install standalone JS dependencies (`spikes/sp1/pnpm-workspace.yaml` isolates this package from the root monorepo workspace):

```bash
cd spikes/sp1
pnpm install
```

Build the program (pinned to platform-tools `v1.52` / SBPF `v0`):

```bash
cd spikes/sp1
# On a fresh clone without target/deploy/sp1_pos-keypair.json, sync the generated keypair first:
# anchor keys sync
pnpm run build:program
```

## Local Run (Local Base Validator + Local MagicBlock ER 2.0.3)

`mb-stack` (pinned to `@magicblock-labs/ephemeral-validator@2.0.3` because `2.1.3`/`2.2.0` ship an SBPF v3 `DELeGG...so` that Agave `3.1.10`'s `solana-test-validator` rejects with `Program is not deployed`) starts a local Solana validator (`127.0.0.1:8899`) pre-loaded with the MagicBlock Delegation Program (`DELeGG...`) and Session Keys Program (`KeyspM...`), plus the local Ephemeral Validator (`127.0.0.1:7799`, WS `127.0.0.1:7800`, identity `mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev`) and Query Filtering Service (`127.0.0.1:6699`).

Terminal 1 — start the local stack:

```bash
cd spikes/sp1
pnpm run stack:local
```

Terminal 2 — deploy and run the 2-minute benchmark (3 clients x 10 Hz):

```bash
cd spikes/sp1
pnpm run bench:local -- --clients 3 --rate 10 --duration 120 --out results/local-3c-10hz-120s.json
```

Stop `mb-stack` in Terminal 1 with `Ctrl+C` when finished.

## Devnet Run (One Command Once Wallet Is Funded)

Ensure `~/.config/solana/id.json` has devnet SOL (measured locally: `~2.40 SOL` one-time rent for deploying the 337 KB `sp1_pos.so` binary + `~0.02 SOL` net per 3-client run after sweeping unused temporary client SOL; keep at least `~2.6 SOL` for first run or `~0.1 SOL` for subsequent runs).

One-command devnet run (builds/deploys if needed, initializes 3 clients, creates V2 session keys, delegates to devnet ER, runs 2 minutes at 10 Hz, undelegates, and writes JSON + console summary):

```bash
cd spikes/sp1 && pnpm run bench:devnet -- --clients 3 --rate 10 --duration 120 --out results/devnet-3c-10hz-120s.json
```

To target a specific devnet ER region, pass `--er-rpc`, `--er-ws`, and `--validator`:

```bash
# EU devnet ER (default for --env devnet)
cd spikes/sp1 && pnpm run bench:devnet -- \
  --er-rpc https://devnet-eu.magicblock.app \
  --er-ws wss://devnet-eu.magicblock.app \
  --validator MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e \
  --clients 3 --rate 10 --duration 120 \
  --out results/devnet-eu-3c-10hz-120s.json

# US devnet ER
cd spikes/sp1 && pnpm run bench:devnet -- \
  --er-rpc https://devnet-us.magicblock.app \
  --er-ws wss://devnet-us.magicblock.app \
  --validator MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd \
  --clients 3 --rate 10 --duration 120 \
  --out results/devnet-us-3c-10hz-120s.json

# Asia devnet ER
cd spikes/sp1 && pnpm run bench:devnet -- \
  --er-rpc https://devnet-as.magicblock.app \
  --er-ws wss://devnet-as.magicblock.app \
  --validator MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57 \
  --clients 3 --rate 10 --duration 120 \
  --out results/devnet-as-3c-10hz-120s.json
```

## CLI Flags & Environment Variables

| Flag | Env Var | Default | Description |
| --- | --- | --- | --- |
| `--env` | `SP1_ENV` | `local` | Preset (`local` or `devnet`) |
| `--l1-rpc` | `L1_RPC_URL` | local `http://127.0.0.1:8899`, devnet `https://rpc.magicblock.app/devnet` | Base-layer Solana RPC |
| `--l1-ws` | `L1_WS_URL` | derived from L1 RPC | Base-layer Solana WS |
| `--er-rpc` | `ER_RPC_URL` | local `http://127.0.0.1:7799`, devnet `https://devnet-eu.magicblock.app` | Ephemeral Rollup RPC |
| `--er-ws` | `ER_WS_URL` | derived from ER RPC | Ephemeral Rollup WS |
| `--router` | `ROUTER_RPC_URL` | devnet `https://devnet-router.magicblock.app` | Magic Router for `getDelegationStatus` |
| `--validator` | `ER_VALIDATOR` | local `mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev` | Validator identity passed to `delegate` |
| `--wallet` | `WALLET_PATH` | `~/.config/solana/id.json` | Payer keypair JSON path |
| `--clients` | `SP1_CLIENTS` | `3` | Concurrent clients |
| `--rate` | `SP1_RATE_HZ` | `10` | Target `move_pos` frequency per client (Hz) |
| `--duration` | `SP1_DURATION_SEC` | `120` | Benchmark duration in seconds |
| `--deploy` | `SP1_DEPLOY=1` | off (`bench:*` scripts pass `--deploy`) | Build & deploy program if not yet on L1 |
| `--skip-undelegate` | `SP1_SKIP_UNDELEGATE=1` | off | Skip undelegating client accounts at end |
| `--session-mode` | `SP1_SESSION_MODE` | `session` | `session` (`SessionTokenV2`) or `direct` (authority signer) |
| `--commitment` | `SP1_COMMITMENT` | `confirmed` | ER RPC/WS commitment (`processed` / `confirmed`) |
| `--out` | `SP1_OUT` | `results/sp1-<env>-<timestamp>.json` | Output JSON report path |
