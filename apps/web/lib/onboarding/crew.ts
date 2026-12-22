import { joinCrew, type CrewMember } from "bots";
import { fetchRoom, findRoomPda, isSeatOccupied, type SnatchersClient } from "sdk";
import { BOT_FILL_EMPTY_SEATS_WITHIN_MS, MIN_PLAYERS } from "shared";
import { Keypair } from "@solana/web3.js";

/** Time the hosted bots get before the page seats its own. */
const HOSTED_BOTS_GRACE_MS = BOT_FILL_EMPTY_SEATS_WITHIN_MS + 1_000;

const JOIN_ATTEMPTS = 3;
const HELD_POLL_MS = 250;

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

function savePageCrew(roomId: bigint, storage: CrewStorage, crew: readonly CrewMember[]): void {
  storage.setItem(
    storageKey(roomId),
    JSON.stringify(crew.map(({ seat, keypair }) => ({ seat, secret: [...keypair.secretKey] }))),
  );
}

/**
 * Fills a new room up to the minimum with bots that run in this tab, unless the hosted bots or
 * friends got there first. A solo guest can then always play, with no server of ours involved.
 * Returns the bots that really hold a seat, also after a reload or a join that failed.
 */
export async function seatPageCrew(options: {
  client: SnatchersClient;
  burner: Keypair;
  roomId: bigint;
  storage: CrewStorage;
  signal?: AbortSignal;
  graceMs?: number;
  /** While this returns true, the free seats are kept for friends. */
  isHeld?: () => boolean;
}): Promise<CrewMember[]> {
  const { client, burner, roomId, storage, signal } = options;
  const [room] = findRoomPda(roomId);
  let crew = loadPageCrew(roomId, storage);
  if (crew.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, options.graceMs ?? HOSTED_BOTS_GRACE_MS));
    while (options.isHeld?.() && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, HELD_POLL_MS));
    }
  }

  let failure: unknown;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const state = await client.connections.withL1Fallback((conn) => fetchRoom(conn, room));
    if (!state) return [];
    const seated = crew.flatMap(({ keypair }) => {
      const seat = state.players.findIndex((key) => key.equals(keypair.publicKey));
      return seat < 0 ? [] : [{ seat, keypair }];
    });
    const missing = MIN_PLAYERS - state.players.filter(isSeatOccupied).length;
    // The first delegation closes the room for new players.
    if (missing <= 0 || state.delegatedPlayers !== 0) return seated;
    if (attempt === JOIN_ATTEMPTS) throw failure;

    const waiting = crew.filter((bot) => !seated.some(({ keypair }) => keypair === bot.keypair));
    const joining = state.players
      .flatMap((key, seat) => (isSeatOccupied(key) ? [] : [seat]))
      .slice(0, missing)
      .map((seat, index) => ({ seat, keypair: waiting[index]?.keypair ?? Keypair.generate() }));
    crew = [...seated, ...joining];
    // Saved first: a seat whose key is gone would stand still for the whole round.
    savePageCrew(roomId, storage, crew);
    try {
      await joinCrew({ client, payer: burner, room, crew: joining });
    } catch (error) {
      // Somebody took one of these seats, or a send failed. Read the room and fill what is left.
      failure = error;
    }
  }
}
