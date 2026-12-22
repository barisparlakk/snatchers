# Market launch and end-to-end test

Scripts that put `snatchers-market` on devnet and prove it with two wallets. They need
`pnpm install && pnpm build`, and nothing else is installed. `deploy.mjs` and `two-wallets.mjs` only
print a plan unless you add `--send`. Both refuse mainnet.

| Script | What it does |
|---|---|
| `build.mjs` | Builds the program and records source hash and `.so` hash in `build.json` |
| `deploy.mjs` | Deploys or upgrades the program without the Solana CLI |
| `two-wallets.mjs` | List, cancel, list again, buy, and every refusal, through the code of `/market` and `/me` |
| `local.mjs` | Proves the two scripts above on a throwaway local validator |

## Build

Devnet stopped accepting new sBPF v0, v1 and v2 programs (SIMD-0500), so the output of
`pnpm build:program` can't be deployed there. `build.mjs` builds sBPF v3 with platform-tools v1.57.
It needs `cargo build-sbf` from an [Agave release](https://github.com/anza-xyz/agave/releases) on
`PATH` (CI uses 3.1.10).

```bash
node tests/market/build.mjs           # writes .artifacts/snatchers_market.so and build.json
node tests/market/build.mjs --check   # builds again and compares with build.json
```

`deploy.mjs` refuses a `.so` that isn't the recorded one, and a record whose source has changed. The
source includes `programs/snatchers`, because the market links it. Build and commit `build.json`
again after a program change.

## Deploy

```bash
node tests/market/deploy.mjs \
  --so tests/market/.artifacts/snatchers_market.so \
  --program ~/.config/snatchers/snatchers-market-keypair.json \
  --payer ~/.config/snatchers/test-wallet-devnet.json \
  --authority ~/.config/snatchers/market-authority-devnet.json
```

The market runs on devnet at `6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867`. Its upgrade authority is
`HLSsZNAM5u9CQVonXB4JQy8fi2nnzHYXnFrHw5CMYCJV`, which has its own key.

Read the plan, then run it again with `--send`. The payer becomes the upgrade authority unless
`--authority <keypair>` names another one, which must then sign every later upgrade.

- **It stopped halfway:** run the same command again. The buffer key is in `.artifacts/`, readable
  only by you, and only the missing chunks are sent.
- **Give up instead:** `deploy.mjs --payer <keypair> --close-buffers --send` returns the buffer's SOL.
- **Go back to an older version:** check out the commit you want, build it there and run
  `deploy.mjs`. It upgrades in place.

## Two wallets

```bash
node tests/market/two-wallets.mjs \
  --seller tests/e2e/.artifacts/last-cashout.json \
  --funder ~/.config/snatchers/test-wallet-devnet.json
```

`--seller` is a JSON file with `asset` (address) and `burnerSecretKey` (64 numbers). The buyer is a
new wallet, paid by the funder. Its key goes to `.artifacts/buyer-<address>.json`, which works as
`--seller` for the next run. `--price` is in SOL (0.01 if left out). An interrupted run leaves the
creature listed at most, and the next run cancels that listing first.

Refusals are simulated, as the pages do before a wallet opens, so they cost nothing.

## Local proof

```bash
node tests/market/local.mjs \
  --so tests/market/.artifacts/snatchers_market.so \
  --program ~/.config/snatchers/snatchers-market-keypair.json \
  --validator <agave>/bin/solana-test-validator
```

Use a validator of the version devnet runs, 4.5 now. It runs the real Metaplex Core program from
`programs/snatchers-market/tests/fixtures`. The game's `Config` is written as an account, and the
creature is minted by Core directly. `--from <file>` upgrades from that `.so`, for example the one on
devnet, instead of from a slightly changed copy. `--keep` leaves the validator running for the web app.
