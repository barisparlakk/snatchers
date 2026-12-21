# Snatchers TypeScript SDK (`sdk`)

Typed TypeScript SDK for the Snatchers Anchor program (`DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry`) on Solana L1 and MagicBlock Ephemeral Rollups (ER).

Built for both the browser game client (`apps/web`) and the Node bot runner (`apps/bots`), with a generic `TransactionSigner` interface so wallet adapters, keypairs, and future session keys plug into the same senders.

## Features

- **Self-contained IDL & types**: bundles `snatchers.json` and `Snatchers` types in `src/idl/`.
- **PDA helpers**: `findConfigPda`, `findRoomPda`, `findPlayerPda`, `findBasePda`, plus delegation and undelegation PDAs.
- **Typed account decoders & fetchers**: `decodeConfig`, `decodeRoom`, `decodePlayerState`, `decodeBase`, `fetchConfig`, `fetchRoom`, `fetchPlayerState`, `fetchBase`, `fetchRoomSnapshot`.
- **Instruction builders** for every IDL instruction a client can send (`init_config`, `create_room`, `join_room`, `delegate_player`, `delegate_base`, `delegate_room`, `start_round`, `schedule_crank`, `crank_tick`, `move_player`, `buy`, `place`, `sell_to_bank`, `buy_insurance`, `lock_door`, `grab`, `deposit`, `tag`, `drop`, `cash_out`, `set_collection`, `end_round`, `add_bot_authority`, `remove_bot_authority`, `assign_bot`, `settle_round`, `abort_room`, `finalize_room`, `process_undelegation`).
- **`ConnectionManager`**: manages L1 RPC, ER RPC + ER WebSocket, and ordered RPC fallback lists (defaults: devnet L1 `https://api.devnet.solana.com`, ER `https://devnet-eu.magicblock.app` / `wss://devnet-eu.magicblock.app`).
- **Real-time subscriptions**: `subscribeRoom(roomId, cb)` subscribes to `Room` plus every `PlayerState` and `Base` on the ER WebSocket and emits decoded snapshots.
- **Senders & typed errors**: fire-and-forget `sendMove` (`skipPreflight: true`, auto-incrementing per-player `u64` `client_sequence`), confirmed `sendAndConfirm`, and `SnatchersProgramError` decoding all IDL error codes.
- **Settlement batching**: `buildSettlementBatches`, `settleRound`, and `abortRoom` handle the 2-account-per-batch ER undelegation flow, L1 ownership polling, and L1 `finalize_room`.

## Workspace usage

Inside the monorepo, depend on `"sdk": "workspace:*"` and import directly from `"sdk"`.

```ts
import {
  ConnectionManager,
  SnatchersClient,
  createKeypairSigner,
  findRoomPda,
  buildCreateRoomIx,
  buildJoinRoomIx,
  buildMovePlayerIx,
  sendAndConfirm,
  sendMove,
  settleRound,
  subscribeRoom,
  isSnatchersError,
} from "sdk";
```

## Signer abstraction

Every sender accepts `TransactionSigner`:

```ts
export interface TransactionSigner {
  readonly publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions?<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}
```

- In the browser, pass a wallet adapter signer (or a session-key signer once session keys land).
- In Node / bots, wrap a `Keypair` with `createKeypairSigner(keypair)`.

## Game client example (browser / Phaser)

```ts
import {
  SnatchersClient,
  getRoomStateName,
  isSnatchersError,
  type TransactionSigner,
} from "sdk";

const client = new SnatchersClient({
  l1Endpoints: [
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com",
    "https://rpc.magicblock.app/devnet",
  ],
  erEndpoints: [
    {
      rpcUrl: process.env.NEXT_PUBLIC_ER_RPC_URL ?? "https://devnet-eu.magicblock.app",
      wsUrl: process.env.NEXT_PUBLIC_ER_WS_URL ?? "wss://devnet-eu.magicblock.app",
    },
  ],
});

// Subscribe to Room + all occupied PlayerState and Base accounts on the ER WebSocket
const unsubscribe = client.subscribeRoom(
  roomId,
  (snapshot) => {
    if (!snapshot.room) return;
    const state = getRoomStateName(snapshot.room.state);
    for (const [seat, player] of snapshot.players) {
      // Sync local sequence tracker on reconnect so moves never fail with StaleMove
      if (player.authority.equals(localAuthority)) {
        client.moveSequences.syncFromOnchain(
          snapshot.roomAddress,
          player.address,
          player.state.lastMoveSequence,
        );
      }
      console.log(`seat ${seat} (${state}): (${player.state.x}, ${player.state.y})`);
    }
  },
  { onError: (err) => console.error("ER subscription error:", err) },
);

// Fire-and-forget 10 Hz movement with skipPreflight + monotonic u64 client_sequence.
// With preflight skipped, the RPC returns a signature even for a move that later fails on
// the ER with TooFast, InWall or DoorLocked. A catch here only sees transport failures, so
// reconcile prediction from PlayerState snapshots: when a snapshot's lastMoveSequence reaches
// a sequence you sent, snap to its x/y if they differ from what you predicted.
const pendingMoves = new Map<bigint, { x: number; y: number; signature: string }>();

async function stepPlayer(signer: TransactionSigner, x: number, y: number) {
  const { signature, clientSequence } = await client.sendMove(signer, {
    room: roomId,
    x,
    y,
    // When using a session key, also pass playerAuthority and sessionToken
    // When entering an occupied rival base, pass rivalBase: findBasePda(roomAddr, rivalIdx)[0]
  });
  pendingMoves.set(clientSequence, { x, y, signature });
  return clientSequence;
}

// Clean up on scene exit
await unsubscribe();
```

## Bot runner example (Node)

```ts
import { Keypair } from "@solana/web3.js";
import {
  DEFAULT_DEVNET_ER_VALIDATOR,
  SnatchersClient,
  buildCreateRoomIx,
  buildDelegateBaseIx,
  buildDelegatePlayerIx,
  buildDelegateRoomIx,
  buildEndRoundIx,
  buildJoinRoomIx,
  buildScheduleCrankIx,
  buildStartRoundIx,
  createKeypairSigner,
  findRoomPda,
  getRoomStateName,
  getSeatAccounts,
} from "sdk";

const client = new SnatchersClient();
const botSigner = createKeypairSigner(Keypair.generate());

// 1. Read Config on L1 to get nextRoomId, then create and join a room on L1
const config = await client.fetchConfig();
if (!config) throw new Error("Config not initialized");

const roomId = BigInt(config.nextRoomId.toString(10));
const [roomAddress] = findRoomPda(roomId);

await client.sendAndConfirmL1(
  botSigner,
  buildCreateRoomIx({
    creator: botSigner.publicKey,
    roomId,
    maxPlayers: 4,
    fillWithBots: true,
    msPerSlot: 50,
  }),
);

await client.sendAndConfirmL1(
  botSigner,
  buildJoinRoomIx({
    authority: botSigner.publicKey,
    room: roomAddress,
    baseIdx: 0,
  }),
);

// 2. Delegate every occupied player and base, then delegate the room (all on L1)
await client.sendAndConfirmL1(
  botSigner,
  buildDelegatePlayerIx({
    creator: botSigner.publicKey,
    room: roomAddress,
    baseIdx: 0,
    playerAuthority: botSigner.publicKey,
    validator: DEFAULT_DEVNET_ER_VALIDATOR,
  }),
);
await client.sendAndConfirmL1(
  botSigner,
  buildDelegateBaseIx({
    creator: botSigner.publicKey,
    room: roomAddress,
    baseIdx: 0,
    validator: DEFAULT_DEVNET_ER_VALIDATOR,
  }),
);
// ... delegate remaining seats ...
await client.sendAndConfirmL1(
  botSigner,
  buildDelegateRoomIx({
    creator: botSigner.publicKey,
    room: roomAddress,
    validator: DEFAULT_DEVNET_ER_VALIDATOR,
  }),
);

// 3. Start round on ER, move with fire-and-forget sendMove, then end & settle
await client.sendAndConfirmEr(
  botSigner,
  buildStartRoundIx({ creator: botSigner.publicKey, room: roomAddress }),
);
// Hydra then sends crank_tick every second: income, belt, spawns and the bell.
await client.sendAndConfirmEr(
  botSigner,
  buildScheduleCrankIx({ creator: botSigner.publicKey, room: roomAddress }),
);

await client.sendMove(botSigner, { room: roomAddress, x: 160, y: 120 });

// The crank rings the bell at room.endSlot. If the room is still "running" a few seconds later:
const room = await client.fetchRoom(roomAddress);
if (room && getRoomStateName(room.state) === "running") {
  await client.sendAndConfirmEr(
    botSigner,
    buildEndRoundIx({
      payer: botSigner.publicKey,
      room: roomAddress,
      seatAccounts: getSeatAccounts(roomAddress, room),
      crankScheduled: room.crankScheduled,
    }),
  );
}

// Batches <= 2 seat accounts per ER tx, undelegates room alone, polls L1, and calls finalize_room
const settlement = await client.settleRound(botSigner, roomAddress);
console.log("Finalized on L1:", settlement.finalizeSignature);
```

### Bot seats

A bot wallet joins rooms created with `fillWithBots` through `assign_bot`. The `Config` admin whitelists it once:

```ts
await client.sendAndConfirmL1(adminSigner, buildAddBotAuthorityIx({ admin, authority: bot }));
await client.sendAndConfirmL1(botSigner, buildAssignBotIx({ authority: bot, room, baseIdx: 3 }));
```

## Move ordering

`sendMove` signs and submits the moves of one player in `client_sequence` order, even when the caller doesn't await them. Sequences follow the clock, so a reload or restart continues above the values sent before it. Moves share a blockhash cached for 10 s.

## Example watcher script

Build the SDK first, then run `examples/watch-room.ts` with `ROOM_ID` set to a numeric room ID or base58 room address:

```bash
pnpm -F sdk build
ROOM_ID=0 node packages/sdk/examples/watch-room.ts
```

Optional environment variables:

- `ER_RPC_URL` / `ER_WS_URL`: override the default devnet EU ER endpoints.
- `L1_RPC_URL`: override the default devnet L1 RPC endpoint.
- `WATCH_LAYER`: `"er"` (default) or `"l1"` (for watching an undelegated lobby).
- `JOIN_BASE_IDX` + `KEYPAIR_PATH`: optionally join the room on L1 at seat `0..5` using a local keypair JSON file before watching snapshots.

## Marketplace

The SDK also includes the typed L1 client for the `snatchers-market` Metaplex Core NFT marketplace program (`6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867`):

- **IDL & coder**: `SNATCHERS_MARKET_IDL`, `SnatchersMarket`, `getMarketCoder`, `createMarketCoder`.
- **PDAs**: `findListingPda(asset)` (`["listing", asset]`) and `findMarketConfigPda()` (`["config"]` under `snatchers`).
- **Instruction builders** (`bigint` lamports only, never `number`): `buildListIx`, `buildBuyListingIx` (requires `expectedPriceLamports: bigint` to protect buyers from relists at a higher price), and `buildCancelListingIx`.
- **Decoders & fetchers**: `decodeListing`, `encodeListing`, `fetchListing`, `fetchListingByAddress`, and `fetchListings(connection, { seller?, commitment? })` (filters via `getProgramAccounts` `memcmp` on discriminator and optional seller, skipping malformed accounts).
- **Typed errors**: `MarketErrorCode`, `MarketProgramError`, `isMarketError`, and `parseMarketError`, which checks the program ID in execution logs so overlapping 6000-range codes from `snatchers` or CPI targets are never mislabeled.

```ts
import {
  SnatchersClient,
  buildBuyListingIx,
  buildCancelListingIx,
  buildListIx,
  fetchListing,
  fetchListings,
  isMarketError,
  parseMarketError,
} from "sdk";

const client = new SnatchersClient();
const l1 = client.connections.l1;

// List a Metaplex Core creature asset for 1.25 SOL
await client.sendAndConfirmL1(
  sellerSigner,
  buildListIx({
    seller: sellerSigner.publicKey,
    collection,
    asset,
    priceLamports: 1_250_000_000n,
  }),
);

// Query active listings (optionally filtered by seller)
const listings = await fetchListings(l1, { seller: sellerSigner.publicKey, commitment: "confirmed" });
const active = await fetchListing(l1, asset);

// Buy at the exact expected price (checked onchain to prevent relist front-running)
if (active) {
  try {
    await client.sendAndConfirmL1(
      buyerSigner,
      buildBuyListingIx({
        buyer: buyerSigner.publicKey,
        seller: active.seller,
        collection,
        asset: active.asset,
        expectedPriceLamports: active.priceLamports,
      }),
    );
  } catch (err) {
    const marketErr = parseMarketError(err);
    if (isMarketError(marketErr, "PriceMismatch")) {
      // Price changed before the purchase landed; re-fetch and prompt again.
    }
  }
}

// Cancel an active (or stale) listing and reclaim rent
await client.sendAndConfirmL1(
  sellerSigner,
  buildCancelListingIx({ seller: sellerSigner.publicKey, collection, asset }),
);
```

## Testing & building

```bash
pnpm -F sdk build
pnpm test
pnpm lint
```

## Session keys (S-08)

Gameplay instructions on the ER accept a MagicBlock session key in place of the player's wallet. `createSession` creates a `session_token_v2` on L1 with **one** signature from the authority, tops up the session signer for fees, and stores the key in `localStorage`. Storage errors are caught, so private browsing still works for the current page. A burner authority signs locally, so the guest flow never opens a wallet prompt.

```ts
import { ensureSession, isSessionExpired } from "sdk";

// Call before each round. Reuses the stored session if it outlasts a full round, or creates one.
const session = await ensureSession({ connections, authority: walletOrBurnerSigner });

await client.sendMove(session.signer, {
  room: roomId,
  x,
  y,
  playerAuthority: session.authority,
  sessionToken: session.sessionToken,
});

if (isSessionExpired(session)) {
  // Call ensureSession again; expired entries are dropped from storage automatically.
}
```

The default validity is 4 hours; the session program caps it at 7 days. `ensureSession` replaces a session with less than `minRemainingSeconds` left (default 420: one round plus two minutes), so a session can't expire mid-round.

Each session key gets a 0.01 SOL top-up. When a session is replaced or expires, its key stays in storage until `sweepRetiredSessions` has returned the leftover lamports to the authority; `createSession` does this first, without a wallet prompt. A replaced session that is still valid isn't swept until it expires, because another tab may be playing with it. `revokeSession` closes the token, returns its rent and sweeps the key.

## Movement and reconnects

`MoveSender` turns per-frame positions into `move_player` transactions. It sends at 10 Hz, always picks the furthest queued position that is one legal step away, and adds `rivalBase` to every step that ends in a rival base.

```ts
const mover = client.createMoveSender(session.signer, {
  room: roomId,
  playerAuthority: session.authority,
  sessionToken: session.sessionToken,
  start: { x: me.x, y: me.y }, // confirmed position
  ownBaseIdx: me.baseIdx,
  getContext: () => ({ carrying: me.carrying !== null }),
});
mover.push(localX, localY); // every frame
mover.confirm(me.x, me.y); // on every PlayerState update of this player
mover.reset(me.x, me.y); // after a tag or another jump the player didn't make
```

Moves skip preflight, so a program rejection doesn't come back as an error. They can also overtake each other, and then the program refuses every step after the late one as `TooFast`. With `confirm`, the sender notices within 600 ms, goes back to the confirmed position and repeats the missing steps, so the player doesn't jump back. `onRewind` reports it.

`subscribeRoom` re-reads the whole room after a dropped WebSocket reconnects or the ER endpoint changes, and emits a snapshot with `updatedKind: "resync"`. It reads once more a second later, for changes made while web3.js was subscribing again. `onConnectionState` reports `connected` and `disconnected`. The returned function unsubscribes; its `resync()` forces a re-read.

## Gameplay actions

Every gameplay builder takes the same seat fields. Send them to the ER with `sendAndConfirmEr`.

```ts
const seat = {
  payer: session.signer.publicKey,
  sessionToken: session.sessionToken,
  room: roomId,
  players: snapshot.room.players, // fixed once the round starts
  baseIdx: me.baseIdx,
};

await client.sendAndConfirmEr(session.signer, buildGrabIx({ ...seat, rivalIdx: 4, pedestalIdx: 0 }));
```

| Builder | Extra fields | Where the player must be |
| --- | --- | --- |
| `buildBuyIx` | `beltSlot`, `expectedCreatureId` | Within 40 px of the creature on the belt |
| `buildPlaceIx`, `buildSellToBankIx`, `buildBuyInsuranceIx` | `pedestalIdx` | Inside their own base |
| `buildLockDoorIx` | none | Anywhere |
| `buildGrabIx` | `rivalIdx`, `pedestalIdx` | Inside the rival base, near the pedestal |
| `buildTagIx` | `carrierIdx` | Near the thief |
| `buildDepositIx`, `buildDropIx` | `victimIdx: stolenFromSeat(me)` | Deposit: through their own door. Drop: anywhere |

The builders add the other seats' accounts where the program settles income, so pass the full `players` list. A failed action throws `SnatchersProgramError`; its `errorName` says why, for example `LockRecharging` or `CreatureNotAvailable`.

A stolen deposit commits both bases to Solana. `parseCreatureStolen(logs)` reads the `CreatureStolen` event from its transaction logs. Show an explorer link only when `committed` is true: the ER takes 10 commits per base each round, and later steals reach Solana at settlement.

## Cash out

After `settleRound`, the owner can turn each creature that is still on a pedestal into a Metaplex Core NFT. Send it to L1:

```ts
const base = await client.fetchBase(baseAddress, "l1");
const creature = base.pedestals[0];
await client.sendAndConfirmL1(
  ownerSigner,
  buildCashOutIx({
    owner: ownerSigner.publicKey,
    recipient: phantomWallet, // optional
    room: roomId,
    baseIdx: me.baseIdx,
    pedestalIdx: 0,
    creatureId: creature.id.toString(),
  }),
);
const [nft] = findCreatureAssetPda(creature.id.toString());
```

- The owner's own wallet must sign. A session key can't.
- An NFT costs about 0.005 SOL. A guest who swept their burner can pass another `payer`, which signs too.
- `cash_out` fails with `RoundNotEnded` until the room is settled, and with `EmptyPedestal` once the creature is cashed out.
- `buildSetCollectionIx` is for the admin: it creates the collection and sets where its metadata is hosted.
