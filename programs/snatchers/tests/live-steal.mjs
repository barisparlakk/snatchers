// Plays the economy and one full steal on devnet, then settles the round. Every action goes
// through the SDK. Build first: pnpm -F shared build && pnpm -F sdk build && pnpm -F bots build
//
//   node programs/snatchers/tests/live-steal.mjs
//
// Costs about 0.05 devnet SOL and takes about 6 minutes. SNATCHERS_E2E_WALLET names the payer
// keypair (default ~/.config/solana/id.json).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findPath, steerToward } from "../../../apps/bots/dist/brain/index.js";
import * as sdk from "../../../packages/sdk/dist/index.js";
import { ARENA_CONTRACT, CONVEYOR_RIDE_DURATION_MS } from "../../../packages/shared/dist/index.js";
import { createRequire } from "node:module";

// The repo root has no dependency on web3.js. Use the copy the SDK uses.
const web3 = createRequire(resolve(import.meta.dirname, "../../../packages/sdk/package.json"))(
  "@solana/web3.js",
);
const { Keypair, SystemProgram } = web3;

const MS_PER_SLOT = 10;
// From `programs/snatchers/src/constants.rs`.
const BELT_START_PX = { x: 400, y: 640 };
const BELT_LENGTH_PX = 1120;
const [VICTIM, THIEF, LOCKER, IDLE] = [1, 4, 0, 3];
const startedAt = Date.now();
const log = (...args) =>
  console.log(`${((Date.now() - startedAt) / 1000).toFixed(1).padStart(6)}s`, ...args);
const l1Link = (signature) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;

const walletPath = process.env.SNATCHERS_E2E_WALLET ?? resolve(homedir(), ".config/solana/id.json");
const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8"))));
const creator = sdk.createKeypairSigner(wallet);
const client = new sdk.SnatchersClient({
  l1RpcUrl: process.env.SNATCHERS_L1_RPC ?? "https://rpc.magicblock.app/devnet",
});
const { connections } = client;

// Time from sending a move to seeing it in the player's account over the WebSocket.
const sentMoves = new Map();
const moveEchoMs = [];
const sendMove = client.sendMove.bind(client);
client.sendMove = (signer, params) => {
  sentMoves.set(`${params.playerAuthority.toBase58()}:${params.x},${params.y}`, Date.now());
  return sendMove(signer, params);
};
const recordEcho = ({ authority, state }) => {
  const key = `${authority.toBase58()}:${state.x},${state.y}`;
  const sentAt = sentMoves.get(key);
  if (sentAt === undefined) return;
  sentMoves.delete(key);
  moveEchoMs.push(Date.now() - sentAt);
};
const percentile = (values, share) =>
  values.toSorted((a, b) => a - b)[Math.ceil(values.length * share) - 1];

// ---- Lobby ------------------------------------------------------------------------------------
const config = await client.fetchConfig();
const roomId = BigInt(config.nextRoomId.toString());
const [room] = sdk.findRoomPda(roomId);
const seats = new Map(
  [VICTIM, THIEF, LOCKER, IDLE].map((index) => {
    const keypair = Keypair.generate();
    return [index, { index, keypair, signer: sdk.createKeypairSigner(keypair) }];
  }),
);
await client.sendAndConfirmL1(creator, [
  sdk.buildCreateRoomIx({
    creator: wallet.publicKey,
    roomId,
    maxPlayers: seats.size,
    fillWithBots: false,
    msPerSlot: MS_PER_SLOT,
  }),
  ...[...seats.values()].map(({ keypair }) =>
    SystemProgram.transfer({
      fromPubkey: wallet.publicKey,
      toPubkey: keypair.publicKey,
      lamports: 6_000_000,
    }),
  ),
]);
await Promise.all(
  [...seats.values()].map(({ index, keypair, signer }) =>
    client.sendAndConfirmL1(
      signer,
      sdk.buildJoinRoomIx({ authority: keypair.publicKey, room, baseIdx: index }),
    ),
  ),
);
// The thief plays with a session key, like a browser player does.
const thiefSession = await sdk.createSession({
  connections,
  authority: seats.get(THIEF).signer,
  topUpLamports: 500_000,
});
log(`room ${roomId} ${room.toBase58()}, 4 seats joined`);

const delegated = [...seats.values()].flatMap(({ index, keypair }) => [
  sdk.buildDelegatePlayerIx({
    creator: wallet.publicKey,
    room,
    baseIdx: index,
    playerAuthority: keypair.publicKey,
  }),
  sdk.buildDelegateBaseIx({ creator: wallet.publicKey, room, baseIdx: index }),
]);
await client.sendAndConfirmL1(creator, delegated.slice(0, 4));
await client.sendAndConfirmL1(creator, [
  ...delegated.slice(4),
  sdk.buildDelegateRoomIx({ creator: wallet.publicKey, room }),
]);
const lobby = await client.fetchRoom(room, "l1");
const seatKeys = sdk.getSeatAccounts(room, lobby);
await until("the ER to pick up the room", async () => {
  const infos = await connections.er.getMultipleAccountsInfo([room, ...seatKeys]);
  return infos.every((info) => info?.owner.equals(sdk.SNATCHERS_PROGRAM_ID));
});
await client.sendAndConfirmEr(creator, sdk.buildStartRoundIx({ creator: wallet.publicKey, room }));
await client.sendAndConfirmEr(
  creator,
  sdk.buildScheduleCrankIx({ creator: wallet.publicKey, room }),
);
log("round started, crank scheduled");

// ---- Round ------------------------------------------------------------------------------------
let snapshot = await client.fetchRoomSnapshot(room);
const movers = new Map();
const unsubscribe = client.subscribeRoom(
  room,
  (next) => {
    snapshot = next;
    for (const [index, mover] of movers) {
      const player = next.players.get(index);
      recordEcho(player);
      const { x, y } = player.state;
      mover.confirm(x, y);
    }
  },
  { onError: (error) => log("subscription error", String(error)) },
);
const roster = snapshot.room.players;
const me = (index) => snapshot.players.get(index).state;
const base = (index) => snapshot.bases.get(index).state;

const actor = (index) => {
  const { keypair, signer } = seats.get(index);
  const session = index === THIEF ? thiefSession : null;
  const active = session?.signer ?? signer;
  const params = {
    payer: active.publicKey,
    room,
    players: roster,
    baseIdx: index,
    sessionToken: session?.sessionToken ?? null,
  };
  return {
    params,
    act: async (name, ix) => {
      const sentAt = Date.now();
      const signature = await client.sendAndConfirmEr(active, ix);
      log(`seat ${index} ${name} confirmed in ${Date.now() - sentAt} ms`, signature);
      return signature;
    },
    walk: (goal) => walk(index, active, keypair.publicKey, session, goal),
  };
};

async function walk(index, signer, authority, session, goal) {
  const own = ARENA_CONTRACT.bases[index];
  const start = { x: me(index).x, y: me(index).y };
  const path = findPath(start, goal);
  assert(path, `no path from ${JSON.stringify(start)} to ${JSON.stringify(goal)}`);
  const carrying = me(index).carrying !== null;
  const context = { playerBaseIndex: own.index, carrying };
  const mover = client.createMoveSender(signer, {
    room,
    playerAuthority: authority,
    sessionToken: session?.sessionToken ?? null,
    start,
    ownBaseIdx: index,
    getContext: () => ({ carrying }),
    onError: (error) => log(`seat ${index} move refused`, String(error)),
    onRewind: ({ x, y }) => log(`seat ${index} repeats its steps from ${x},${y}`),
  });
  movers.set(index, mover);
  mover.confirm(start.x, start.y);
  let position = start;
  for (const waypoint of [...path.waypoints, goal]) {
    for (;;) {
      const step = steerToward(position, waypoint, context);
      if (step.kind !== "move") break;
      position = step.to;
      mover.push(position.x, position.y);
      await sleep(100);
    }
  }
  await until(
    `seat ${index} to arrive`,
    async () => me(index).x === position.x && me(index).y === position.y,
  );
  mover.stop();
}

function beltX(item, slot) {
  const ride = CONVEYOR_RIDE_DURATION_MS / MS_PER_SLOT;
  const travelled = Math.floor(((slot - Number(item.spawnSlot)) * BELT_LENGTH_PX) / ride);
  return BELT_START_PX.x + item.position + (item.fromRight ? -travelled : travelled);
}

const victim = actor(VICTIM);
const thief = actor(THIEF);
const locker = actor(LOCKER);
const victimBase = ARENA_CONTRACT.bases[VICTIM];
const thiefBase = ARENA_CONTRACT.bases[THIEF];
const beltCenter = { x: BELT_START_PX.x + BELT_LENGTH_PX / 2, y: BELT_START_PX.y };

// The thief waits below the belt while the victim shops at its center.
const thiefWaits = thief.walk({ x: beltCenter.x, y: beltCenter.y + 120 });
await locker.act("lock_door", sdk.buildLockDoorIx(locker.params));
await victim.walk(beltCenter);

let creatureId = null;
let price = 0;
await until(
  "a purchase",
  async () => {
    const slot = await connections.er.getSlot("processed");
    const cash = Number(me(VICTIM).cash);
    for (const [beltSlot, item] of snapshot.room.conveyor.entries()) {
      if (!item || Math.abs(beltX(item, slot) - beltCenter.x) > 25) continue;
      if (item.creature.price * 1000 + 70_000 > cash) continue;
      try {
        await victim.act(
          `buy (species ${item.creature.species}, ${item.creature.price} cash)`,
          sdk.buildBuyIx({
            ...victim.params,
            beltSlot,
            expectedCreatureId: item.creature.id.toString(),
          }),
        );
        creatureId = item.creature.id.toString();
        price = item.creature.price;
        return true;
      } catch (error) {
        log("buy missed:", error.errorName ?? String(error));
      }
    }
    return false;
  },
  90_000,
);
await until("the carried creature", async () => me(VICTIM).carrying !== null);

const pedestal = victimBase.pedestals[0];
await victim.walk(pedestal.px);
await victim.act("place", sdk.buildPlaceIx({ ...victim.params, pedestalIdx: 0 }));
await victim.act("buy_insurance", sdk.buildBuyInsuranceIx({ ...victim.params, pedestalIdx: 0 }));
await until("the placed creature", async () => base(VICTIM).pedestals[0] !== null);
const cashBeforeSteal = Number(me(VICTIM).cash);

await thiefWaits;
await thief.walk(pedestal.px);
await thief.act("grab", sdk.buildGrabIx({ ...thief.params, rivalIdx: VICTIM, pedestalIdx: 0 }));
await until("the stolen carry", async () => sdk.stolenFromSeat(me(THIEF)) === VICTIM);
await thief.walk(thiefBase.spawn);
const depositedAt = Date.now();
const deposit = await thief.act(
  "deposit",
  sdk.buildDepositIx({ ...thief.params, victimIdx: sdk.stolenFromSeat(me(THIEF)) }),
);
const details = await connections.er.getTransaction(deposit, {
  commitment: "confirmed",
  maxSupportedTransactionVersion: 0,
});
const [stolen] = sdk.parseCreatureStolen(details?.meta?.logMessages ?? []);
assert.equal(stolen?.creatureId.toString(), creatureId, "CreatureStolen event");
assert.equal(stolen.fromBase, VICTIM);
assert.equal(stolen.toBase, THIEF);
assert.equal(stolen.committed, true, "the first steal commits to L1");

// Both bases stay delegated, and the steal is already on Solana.
const [thiefBaseKey] = sdk.findBasePda(room, THIEF);
await until(
  "the steal on L1",
  async () => {
    const onL1 = await client.fetchBase(thiefBaseKey, "l1");
    return onL1.pedestals.some((item) => item?.id.toString() === creatureId);
  },
  60_000,
);
log(`the steal reached L1 ${Date.now() - depositedAt} ms after the deposit was sent`);
const [commit] = await connections.l1.getSignaturesForAddress(thiefBaseKey, { limit: 1 });
log("L1 commit:", l1Link(commit.signature));
// The payout is 80% of the bank value, which is 70% of the price.
await until(
  "the insurance payout",
  async () => Number(me(VICTIM).cash) >= cashBeforeSteal + price * 1000 * 0.5,
);
assert(
  base(VICTIM).insuredUntilSlot.every((slot) => slot.isZero()),
  "one payout per premium",
);
log(`insurance paid the victim: ${cashBeforeSteal} -> ${Number(me(VICTIM).cash)} milli-cash`);

log(
  `${moveEchoMs.length} moves, send to WebSocket echo:`,
  `p50 ${percentile(moveEchoMs, 0.5)} ms, p95 ${percentile(moveEchoMs, 0.95)} ms`,
);

// ---- Bell and settlement ----------------------------------------------------------------------
await until(
  "the crank to ring the bell",
  async () => sdk.getRoomStateName((await client.fetchRoom(room)).state) === "settling",
  330_000,
);
const atBell = await client.fetchRoom(room);
assert.equal(atBell.crankScheduled, false, "the last tick cancels the crank");
const crank = await connections.er.getAccountInfo(sdk.findHydraCrankPda(room)[0]);
assert(!crank || crank.data.length === 0, "the Hydra crank account is closed");
log("the Hydra crank rang the bell and closed itself");
await unsubscribe();

const settled = await client.settleRound(creator, room);
log("finalize_room:", l1Link(settled.finalizeSignature));
const final = await client.fetchRoom(room, "l1");
assert.equal(sdk.getRoomStateName(final.state), "ended");
const finalBase = await client.fetchBase(thiefBaseKey, "l1");
assert(finalBase.pedestals.some((item) => item?.id.toString() === creatureId));
log("settled on L1: the thief owns the stolen creature");

// ---- Cash out ---------------------------------------------------------------------------------
const thiefWallet = seats.get(THIEF).keypair;
const cashedOut = await client.sendAndConfirmL1(
  creator,
  sdk.buildCashOutIx({
    owner: thiefWallet.publicKey,
    payer: wallet.publicKey,
    recipient: wallet.publicKey,
    room,
    baseIdx: THIEF,
    pedestalIdx: finalBase.pedestals.findIndex((item) => item?.id.toString() === creatureId),
    creatureId: BigInt(creatureId),
  }),
  { additionalSigners: [thiefWallet] },
);
const [asset] = sdk.findCreatureAssetPda(BigInt(creatureId));
const minted = await connections.l1.getAccountInfo(asset);
assert(minted?.owner.equals(sdk.MPL_CORE_PROGRAM_ID), "the NFT exists");
log("cash_out:", l1Link(cashedOut));
log(`NFT: https://explorer.solana.com/address/${asset.toBase58()}?cluster=devnet`);
await sdk.revokeSession({
  connections,
  authority: seats.get(THIEF).signer,
  session: thiefSession,
});
process.exit(0);

async function until(description, check, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}
