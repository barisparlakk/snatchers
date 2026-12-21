import { setTimeout as sleep } from "node:timers/promises";
import type { Keypair } from "@solana/web3.js";
import {
  RoundFeed,
  buildAssignBotIx,
  createKeypairSigner,
  findRoomPda,
  getRoomStateName,
  isSeatOccupied,
  type RoomAccount,
  type SnatchersClient,
} from "sdk";
import { playCrew, type CrewMember } from "../runner/index.js";

const POLL_MS = 1_000;
/** Rooms opened shortly before a restart still get their bots. */
const LOOK_BACK_ROOMS = 3n;
/** A lobby that nobody starts expires after 120 s. */
const START_TIMEOUT_MS = 150_000;

export type Log = (event: string, fields?: Record<string, unknown>) => void;

/** Fills the free seats of every new `fill_with_bots` room and plays them until the bell. */
export async function watchRooms(
  client: SnatchersClient,
  keys: readonly Keypair[],
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  const active = new Set<Promise<void>>();
  let next: bigint | undefined;
  while (!signal.aborted) {
    try {
      const config = await client.fetchConfig();
      if (!config) throw new Error("The game is not initialised on this cluster");
      const newest = BigInt(config.nextRoomId.toString());
      next ??= newest > LOOK_BACK_ROOMS ? newest - LOOK_BACK_ROOMS : 0n;
      for (; next < newest; next++) {
        const roomId = next;
        const run = runRoom(client, keys, roomId, log, signal)
          .catch((error: unknown) => {
            if (!signal.aborted) log("room_failed", { room: roomId, error: String(error) });
          })
          .finally(() => active.delete(run));
        active.add(run);
      }
    } catch (error) {
      log("poll_failed", { error: String(error) });
    }
    await sleep(POLL_MS, undefined, { signal }).catch(() => undefined);
  }
  await Promise.all(active);
}

async function runRoom(
  client: SnatchersClient,
  keys: readonly Keypair[],
  roomId: bigint,
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  const [room] = findRoomPda(roomId);
  const state = await client.fetchRoom(room, "l1");
  if (!state?.fillWithBots || getRoomStateName(state.state) !== "lobby") return;

  const crew = await takeSeats(client, keys, roomId, state, log);
  if (crew.length === 0) return;

  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    signal.throwIfAborted();
    const live = await client.fetchRoom(room).catch(() => null);
    const name = live && getRoomStateName(live.state);
    if (name === "running") break;
    if ((name && name !== "lobby") || Date.now() > deadline) {
      log("round_not_started", { room: roomId });
      return;
    }
    await sleep(500, undefined, { signal });
  }

  const feed = await RoundFeed.open(client, room, {
    onError: (error) => log("feed_error", { room: roomId, error: String(error) }),
  });
  log("round_started", { room: roomId, bots: crew.length });
  await new Promise<void>((done) => {
    const stop = playCrew(feed, crew, {
      onAction: (intent, signature) => log(intent.kind, { room: roomId, signature }),
      onError: (error, intent) =>
        log("bot_error", { room: roomId, action: intent?.kind, error: String(error) }),
    });
    const finish = () => {
      stop();
      unsubscribe();
      signal.removeEventListener("abort", finish);
      clearTimeout(timer);
      done();
    };
    const unsubscribe = feed.onUpdate((next) => {
      if (next.room && getRoomStateName(next.room.state) !== "running") finish();
    });
    const timer = setTimeout(
      finish,
      feed.clock.msUntil(feed.snapshot.room!.endSlot.toNumber()) + 30_000,
    );
    signal.addEventListener("abort", finish);
  });
  await feed.close();
  log("round_over", { room: roomId });
}

async function takeSeats(
  client: SnatchersClient,
  keys: readonly Keypair[],
  roomId: bigint,
  state: RoomAccount,
  log: Log,
): Promise<CrewMember[]> {
  const taken = state.players.filter(isSeatOccupied);
  const free = state.players.flatMap((key, seat) => (isSeatOccupied(key) ? [] : [seat]));
  const spare = keys.filter((key) => !taken.some((other) => other.equals(key.publicKey)));
  const crew = state.players.flatMap((authority, seat): CrewMember[] => {
    const keypair = keys.find((key) => key.publicKey.equals(authority));
    return keypair ? [{ seat, keypair }] : [];
  });
  const [room] = findRoomPda(roomId);
  const joins = free
    .slice(0, Math.max(0, state.maxPlayers - taken.length))
    .flatMap((seat, index): CrewMember[] => {
      const keypair = spare[index];
      return keypair ? [{ seat, keypair }] : [];
    });
  await Promise.all(
    joins.map(async (member) => {
      try {
        const signature = await client.sendAndConfirmL1(
          createKeypairSigner(member.keypair),
          buildAssignBotIx({
            authority: member.keypair.publicKey,
            room,
            baseIdx: member.seat,
          }),
        );
        crew.push(member);
        log("seat_taken", { room: roomId, seat: member.seat, signature });
      } catch (error) {
        // Usually a human took the seat first.
        log("seat_missed", { room: roomId, seat: member.seat, error: String(error) });
      }
    }),
  );
  return crew;
}
