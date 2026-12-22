import {
  RoundFeed,
  SnatchersClient,
  beltItemPosition,
  findBasePda,
  findCreatureAssetPda,
  findRoomPda,
  getCarryKindName,
  getRoomStateName,
  type CreatureRec,
  type RoomSnapshot,
} from "../../packages/sdk/dist/index.js";
import {
  MUTATION_BY_ID,
  RARITY_BY_ID,
  SPECIES_BY_ID,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "../../packages/shared/dist/index.js";

/** api.devnet.solana.com answers 429 to normal use. */
export const L1_RPC_URL = process.env.E2E_L1_RPC_URL ?? "https://rpc.magicblock.app/devnet";
export const ER_RPC_URL = process.env.E2E_ER_RPC_URL ?? "https://devnet-eu.magicblock.app";

const METAPLEX_CORE_PROGRAM = "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d";
const CORE_KEY_ASSET_V1 = 1;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Ends a `poll` at once, because waiting longer can't help. */
export class Fatal extends Error {}

/** Read-only: this package never signs or sends a transaction. */
export function createChainReader(): SnatchersClient {
  return new SnatchersClient({ l1RpcUrl: L1_RPC_URL, erRpcUrl: ER_RPC_URL });
}

export async function poll<T>(
  what: string,
  timeoutMs: number,
  read: () => Promise<T | null | undefined | false>,
  intervalMs = 1_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      if (error instanceof Fatal) throw error;
      lastError = error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`${what} (waited ${Math.round(timeoutMs / 1000)} s)`, { cause: lastError });
    }
    await sleep(intervalMs);
  }
}

/** Follows a running room on the rollup. */
export async function openFeed(client: SnatchersClient, roomId: string): Promise<RoundFeed> {
  await poll(`Room ${roomId} isn't running on the rollup`, 30_000, async () => {
    const room = await client.fetchRoom(roomId);
    return room !== null && getRoomStateName(room.state) === "running";
  });
  return RoundFeed.open(client, findRoomPda(roomId)[0]);
}

export function creatureLabel(creature: CreatureRec): string {
  const mutation = creature.mutation ? `${MUTATION_BY_ID[creature.mutation as MutationId].name} ` : "";
  const rarity = RARITY_BY_ID[creature.rarity as RarityId].name;
  return `${mutation}${rarity} ${SPECIES_BY_ID[creature.species as SpeciesId].name}`;
}

/** The creatures the settled round left on a seat's pedestals on Solana. */
export async function settledCreatures(
  client: SnatchersClient,
  roomId: string,
  seat: number,
): Promise<CreatureRec[]> {
  const base = await client.fetchBase(findBasePda(findRoomPda(roomId)[0], seat)[0], "l1");
  return (base?.pedestals ?? []).filter((creature) => creature !== null);
}

/** A public key. The type comes from the SDK, so this package needs no Solana dependency. */
export type Address = RoundFeed["room"];

export interface MintedAsset {
  readonly asset: string;
  readonly creature: string;
  readonly signature: string;
}

/**
 * Proves a cash-out on Solana: the transaction succeeded, and it made a Metaplex Core asset for one
 * of `candidates` that belongs to `owner`.
 */
export async function confirmMint(
  client: SnatchersClient,
  signature: string,
  owner: Address,
  candidates: readonly CreatureRec[],
): Promise<MintedAsset> {
  const { l1 } = client.connections;
  const transaction = await poll(`Mint ${signature} isn't on Solana`, 45_000, () =>
    l1.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }),
  );
  if (transaction.meta?.err) {
    throw new Error(`Mint ${signature} failed: ${JSON.stringify(transaction.meta.err)}`);
  }
  const touched = new Set(
    transaction.transaction.message.staticAccountKeys.map((key) => key.toBase58()),
  );
  const minted = candidates.flatMap((creature) => {
    const [asset] = findCreatureAssetPda(creature.id.toString());
    return touched.has(asset.toBase58()) ? [{ creature, asset }] : [];
  })[0];
  if (!minted) throw new Error(`Mint ${signature} is for none of the player's creatures`);

  const account = await poll(`Asset ${minted.asset.toBase58()} doesn't exist`, 30_000, () =>
    l1.getAccountInfo(minted.asset, "confirmed"),
  );
  if (account.owner.toBase58() !== METAPLEX_CORE_PROGRAM || account.data[0] !== CORE_KEY_ASSET_V1) {
    throw new Error(`${minted.asset.toBase58()} isn't a Metaplex Core asset`);
  }
  // AssetV1: a key byte, then the owner.
  if (!account.data.subarray(1, 33).equals(owner.toBytes())) {
    throw new Error(`${minted.asset.toBase58()} doesn't belong to ${owner.toBase58()}`);
  }
  return {
    asset: minted.asset.toBase58(),
    creature: creatureLabel(minted.creature),
    signature,
  };
}

/** Everything about a room that helps to explain a failure, as plain JSON. */
export function describeRoom(snapshot: RoomSnapshot, slot: number) {
  const { room } = snapshot;
  if (!room) return { room: snapshot.roomAddress.toBase58(), state: "missing" };
  const seconds = (untilSlot: number) =>
    Number((Math.max(0, untilSlot - slot) * (room.msPerSlot / 1000)).toFixed(1));
  return {
    room: snapshot.roomAddress.toBase58(),
    state: getRoomStateName(room.state),
    slot,
    secondsLeft: seconds(room.endSlot.toNumber()),
    belt: room.conveyor.flatMap((item) => {
      const at = item && beltItemPosition(item, slot, room.msPerSlot);
      return at
        ? [{ creature: creatureLabel(item.creature), price: item.creature.price, x: at.x }]
        : [];
    }),
    seats: [...snapshot.players.values()].map(({ seatIndex, authority, state }) => {
      const base = snapshot.bases.get(seatIndex)?.state;
      return {
        seat: seatIndex,
        wallet: authority.toBase58(),
        x: state.x,
        y: state.y,
        cash: Number(state.cash.toString()) / 1000,
        stunnedSec: seconds(state.stunnedUntilSlot.toNumber()),
        carrying: state.carrying && {
          kind: getCarryKindName(state.carrying.kind),
          creature: creatureLabel(state.carrying.creature),
          fromSeat: state.carrying.fromBase,
        },
        pedestals: base?.pedestals.map((creature) => creature && creatureLabel(creature)),
        lockedSec: base && seconds(base.lockUntilSlot.toNumber()),
        lockReadyInSec: base && seconds(base.lockReadySlot.toNumber()),
      };
    }),
  };
}
