import { joinCrew, type CrewMember } from "bots";
import { fetchRoom, findRoomPda, isSeatOccupied, type SnatchersClient } from "sdk";
import { BOT_FILL_EMPTY_SEATS_WITHIN_MS, MIN_PLAYERS } from "shared";
import { Keypair } from "@solana/web3.js";

/** Time the hosted bots get before the page seats its own. */
const HOSTED_BOTS_GRACE_MS = BOT_FILL_EMPTY_SEATS_WITHIN_MS + 1_000;

type CrewStorage = Pick<Storage, "getItem" | "setItem">;

const storageKey = (roomId: bigint) => `snatchers:crew:${roomId}`;

/** Bots this tab plays in `roomId`, so a reload keeps them going. */
export function loadPageCrew(roomId: bigint, storage: CrewStorage): CrewMember[] {
  try {
    const saved = JSON.parse(storage.getItem(storageKey(roomId)) ?? "[]") as {
      seat: number;
      secret: number[];
    }[];
    return saved.map(({ seat, secret }) => ({
      seat,
      keypair: Keypair.fromSecretKey(Uint8Array.from(secret)),
    }));
  } catch {
    return [];
  }
}

/**
 * Fills a new room up to the minimum with bots that run in this tab, unless the hosted bots or
 * friends got there first. A solo guest can then always play, with no server of ours involved.
 */
export async function seatPageCrew(options: {
  client: SnatchersClient;
  burner: Keypair;
  roomId: bigint;
  storage: CrewStorage;
  signal?: AbortSignal;
  graceMs?: number;
}): Promise<CrewMember[]> {
  const { client, burner, roomId, storage, signal } = options;
  const existing = loadPageCrew(roomId, storage);
  if (existing.length > 0) return existing;

  await new Promise((resolve) => setTimeout(resolve, options.graceMs ?? HOSTED_BOTS_GRACE_MS));
  signal?.throwIfAborted();
  const [room] = findRoomPda(roomId);
  const state = await client.connections.withL1Fallback((conn) => fetchRoom(conn, room));
  if (!state || state.delegatedPlayers !== 0) return [];
  const missing = MIN_PLAYERS - state.players.filter(isSeatOccupied).length;
  const crew = state.players
    .flatMap((key, seat) => (isSeatOccupied(key) ? [] : [seat]))
    .slice(0, Math.max(0, missing))
    .map((seat) => ({ seat, keypair: Keypair.generate() }));
  if (crew.length === 0) return [];
  // Saved first: a seat whose key is gone would stand still for the whole round.
  storage.setItem(
    storageKey(roomId),
    JSON.stringify(crew.map(({ seat, keypair }) => ({ seat, secret: [...keypair.secretKey] }))),
  );
  await joinCrew({ client, payer: burner, room, crew });
  return crew;
}
