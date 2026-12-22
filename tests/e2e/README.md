# End-to-end test: one guest, one real round

Plays the live game in Chrome with real key presses and clicks: the landing page, the tutorial, a full
round against bots, the bell, the ranking, and a creature cashed out as an NFT. The mint is checked on
Solana devnet. The game has no test hooks. To know where to walk, the test reads the public room accounts
on the rollup.

This is its own package with its own lockfile. The root `pnpm install`, `lint` and `test` don't include it.

## Run it

It needs Node 24, pnpm 10 and Google Chrome. From the repo root:

```bash
pnpm install --frozen-lockfile && pnpm build   # the test uses the built sdk, bots and shared packages
cd tests/e2e
pnpm install --ignore-workspace --frozen-lockfile
pnpm e2e                    # one round, about 6 minutes
pnpm e2e --repeat-each=5    # five rounds, one after the other
```

Each run is a new guest and takes one payout from the shared faucet. The faucet limits how many a network
gets per hour, so there are no automatic retries.

| Variable | Default |
|---|---|
| `E2E_BASE_URL` | `https://playsnatchers.vercel.app` |
| `E2E_HEADED` | Set to `1` to watch the browser |
| `E2E_L1_RPC_URL` | `https://rpc.magicblock.app/devnet`. Don't use `api.devnet.solana.com`: it answers 429 |
| `E2E_ER_RPC_URL` | `https://devnet-eu.magicblock.app` |

## When it fails

The error starts with the name of the step. `.artifacts/test-results/` has, for each run:

- `timeline.txt`: what the player did and what the page reported, with seconds since the start
- `chain-state.json`: every seat, pedestal, lock and belt item at the moment of the failure
- a screenshot and `trace.zip` (`pnpm exec playwright show-trace <file>`)

`pnpm report` opens the HTML report. `.artifacts/runs.jsonl` gets one line per run.

A missed purchase, a robbery or a failed raid is part of the game, so the player carries on and the
timeline says so. Everything else fails the run, also an error in the browser console.

## Wallets with an NFT

After a cash-out the test writes `.artifacts/cashout-<room>.json` and `.artifacts/last-cashout.json`:
`room`, `asset`, `creature`, `signature`, `owner` (public key) and `burnerSecretKey` (64 numbers, the
format of a Solana keypair file). The files hold a secret key: git ignores them, only your user can
read them, and the trace is paused while the key is read.

## Files

- `pilot.ts`: drives one seat with the keyboard. `walkTo`, `buy`, `place`, `lockDoor`, `steal`, `chase`.
  It needs a Playwright page in a running round, so other scripts can use it:

  ```ts
  const feed = await openFeed(createChainReader(), roomId);
  const pilot = new Pilot({ page, feed, seat, log: console.log });
  if (await pilot.buy()) await pilot.place();
  await pilot.steal();
  await pilot.dispose();
  ```

- `strategy.ts`: plays on until the bell and keeps enough creatures to cash one out
- `chain.ts`: reads rooms and checks the mint. It never signs anything
- `guest-round.e2e.ts`: the test
