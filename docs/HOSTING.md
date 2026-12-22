# Hosting Snatchers on devnet

Two things need a host: the web app, and one process with the faucet and the room watcher. The game
itself runs on Solana and the MagicBlock rollup, and a guest's own page plays the bots, so a round
needs no game server.

## 1. Faucet and room watcher

A guest starts with an empty wallet, so nobody can play without the faucet. The watcher saves finished
rounds to Supabase, which the leaderboard reads. Both run in one process on one port, because free
hosting usually covers a single always-on service.

1. Create a Supabase project and run `apps/services/supabase/migrations/` in order.
2. Create a treasury keypair just for the faucet and send it devnet SOL. One guest costs 0.05 SOL.
   Don't use the program's upgrade authority: the faucet key sits on a server.
3. Run **exactly one** Node 24 instance from the repo root:

   ```bash
   pnpm install --frozen-lockfile
   pnpm --filter "services^..." build && pnpm --filter services build
   pnpm --filter services start:hosted
   ```

| Variable | Value |
|---|---|
| `PORT` | Set by most hosts, Render included. Without it `FAUCET_PORT` applies, default 4001 |
| `SOLANA_RPC_URL` | Your own devnet RPC. **Not `https://api.devnet.solana.com`**: it answers 429 to normal use, and then neither the faucet nor the watcher works reliably |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | From the Supabase project |
| `TREASURY_KEYPAIR` | The treasury key as a JSON array. Secret |
| `FAUCET_IP_HASH_SALT` | Any long random string. Secret |
| `FAUCET_CORS_ORIGINS` | The web app's origin, for example `https://snatchers.example` |
| `FAUCET_CLIENT_IP_SOURCE` | `fly-client-ip` on Fly.io, `xff:1` behind one proxy. With the default every guest shares one limit |
| `FAUCET_IP_LIMIT` | Default 5 per hour. Raise it if a whole room plays from one network |
| `WATCHER_FINISHER_SECRET_KEY` | Recommended: a funded devnet key as a JSON array, see below. Secret |
| `WATCHER_FINISH_GRACE_MS` | Default 90000. How long after the bell the pages may finish the round themselves |

A guest's own page ends and settles the round. If the guest closes it first, the round stays on the
rollup, and only the watcher can finish it. It does so once `WATCHER_FINISHER_SECRET_KEY` is set, for old
rooms too. Create a keypair just for this and send it 0.05 devnet SOL: a round costs 0.000005 SOL, and
the key needs no rights in the game. Without the key, or with a broken one, the watcher only watches.

The watcher needs no other variables of its own. If the RPC has a separate WebSocket address, set
`SOLANA_WS_URL` too.

| Path | Answers |
|---|---|
| `GET /health` | The faucet: `"ok": true` when it can pay. Use this one as the host's health check and for a keep-awake cron job |
| `GET /watcher/healthz` | The watcher: 200 when it follows the chain and saves, 503 when it does not. `finisherEnabled` says whether it finishes rounds, `counters.roundsFinished` and `counters.finishErrors` how that goes. `eventLoopDelayP99Ms` is how late the process runs: if it stays above a few hundred, the CPU is at its limit and payouts get slow |

Do not use `/watcher/healthz` as the host's health check: the host would restart a working faucet. If
the watcher cannot start, the faucet keeps running, the log shows `hosted_watcher_start_failed` with the
reason, and the start is tried again after 5 seconds, then with growing delays up to 5 minutes.

`start:faucet` and `start:watcher` still run each one alone. Run only one watcher per database. All
options are in the [faucet README](../apps/services/faucet/README.md) and the
[watcher README](../apps/services/watcher/README.md).

## 2. Web app

Any Node 24 host that builds from the whole repo works. On Vercel, set the root directory to
`apps/web`, keep "Include files outside the root directory" on, and use this build command:

```bash
cd ../.. && pnpm --filter "web^..." build && pnpm --filter web build
```

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_FAUCET_URL` | The faucet's https address |
| `NEXT_PUBLIC_SITE_URL` | The app's own https address. NFT metadata links to it |
| `NEXT_PUBLIC_CORE_COLLECTION` | `2cTa89aXWJLCrE7yGDc7P639F9zEqKcd9xfSKovx6dM6` |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | Recommended: your own devnet RPC. The shared default answers 429 when several people play from one network. The address is visible in the browser, so restrict the key to your domain |

These values are baked in at build time. Build again after changing one.

## 3. After the first deploy

Point the NFT collection at the site. The web app serves each creature's metadata and art from the
traits on its NFT, so there is nothing to upload. Only the `Config` admin can do this:

```bash
pnpm --filter "sdk..." build
node packages/sdk/scripts/set-collection.mjs https://<site>/nft/collection.json
```

NFTs minted before this keep their old metadata address, so do it before the demo recording.

## 4. Check

1. `https://<site>/nft/collection.json` and the image it names both open.
2. In a private window: **Play as guest**, reach the yard, play to the bell, cash out a creature.
3. Press **Wait for friends** while the room opens, and join from a second browser with the link.
4. Play a round on a phone.
5. The treasury holds enough for the judging period: 0.05 SOL per guest and hour.
