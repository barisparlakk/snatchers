# Hosting Snatchers on devnet

Two things need a host: the web app and the faucet. The game itself runs on Solana and the MagicBlock
rollup, and a guest's own page plays the bots, so a round needs no game server.

## 1. Faucet

A guest starts with an empty wallet, so nobody can play without the faucet.

1. Create a Supabase project and run `apps/services/supabase/migrations/` in order.
2. Create a treasury keypair just for the faucet and send it devnet SOL. One guest costs 0.05 SOL.
   Don't use the program's upgrade authority: the faucet key sits on a server.
3. Run **exactly one** Node 24 instance from the repo root:

   ```bash
   pnpm install --frozen-lockfile
   pnpm --filter "services^..." build && pnpm --filter services build
   pnpm --filter services start:faucet
   ```

| Variable | Value |
|---|---|
| `SOLANA_RPC_URL` | A devnet RPC |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | From the Supabase project |
| `TREASURY_KEYPAIR` | The treasury key as a JSON array. Secret |
| `FAUCET_IP_HASH_SALT` | Any long random string. Secret |
| `FAUCET_CORS_ORIGINS` | The web app's origin, for example `https://snatchers.example` |
| `FAUCET_CLIENT_IP_SOURCE` | `fly-client-ip` on Fly.io, `xff:1` behind one proxy. With the default every guest shares one limit |
| `FAUCET_IP_LIMIT` | Default 5 per hour. Raise it if a whole room plays from one network |

`GET /health` answers `"ok": true` when it can pay. All options are in the
[faucet README](../apps/services/faucet/README.md).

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
