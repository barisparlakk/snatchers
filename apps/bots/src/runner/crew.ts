import { SystemProgram, type Keypair, type PublicKey } from "@solana/web3.js";
import {
  buildJoinRoomIx,
  createKeypairSigner,
  getRoomStateName,
  type RoundFeed,
  type SnatchersClient,
} from "sdk";
import { BOT_DIFFICULTIES } from "shared";
import type { ScriptedGuarantees } from "../brain/index.js";
import { BotPlayer, type BotPlayerOptions } from "./bot.js";

/** Seat rent on devnet (2.6M), the wallet's own rent-exempt minimum (0.33M) and a little spare. */
export const CREW_SEAT_LAMPORTS = 2_950_000;

export interface CrewMember {
  readonly seat: number;
  readonly keypair: Keypair;
}

/**
 * Seats bots as ordinary players. `payer` covers their rent, so this needs no whitelisted bot
 * wallet: a guest's own page can fill its room and play the crew. Rejects when a seat failed, but
 * only after every join has finished, so the caller can read which seats are taken.
 */
export async function joinCrew(options: {
  client: SnatchersClient;
  payer: Keypair;
  room: PublicKey;
  crew: readonly CrewMember[];
}): Promise<void> {
  const { client, payer, room, crew } = options;
  const joins = await Promise.allSettled(
    crew.map(({ seat, keypair }) =>
      client.sendAndConfirmL1(
        createKeypairSigner(payer),
        [
          SystemProgram.transfer({
            fromPubkey: payer.publicKey,
            toPubkey: keypair.publicKey,
            lamports: CREW_SEAT_LAMPORTS,
          }),
          buildJoinRoomIx({ authority: keypair.publicKey, room, baseIdx: seat }),
        ],
        { additionalSigners: [keypair] },
      ),
    ),
  );
  const failed = joins.find((join) => join.status === "rejected");
  if (failed) throw failed.reason;
}

/** A bot with a good aim leaves a new player no chance to get away with a first raid. */
const HUMAN_HEAD_START_MS = 4_000;

/** Role 0 goes for the human early, and two bots fight over legendaries. */
function guaranteesFor(role: number): ScriptedGuarantees {
  return {
    raidHumanBeforeMs: role === 0 ? 75_000 : undefined,
    chaseHumanThief: true,
    humanHeadStartMs: HUMAN_HEAD_START_MS,
    contestLegendary: role < 2,
  };
}

/**
 * Deals the roles by seat and moves them on by one with every room, so the hard bot isn't always
 * the same neighbour. The same crew gets the same roles again after a reload.
 */
export function crewRoles(roomId: number, seats: readonly number[]): Map<number, number> {
  const sorted = [...seats].sort((a, b) => a - b);
  return new Map(sorted.map((seat, index) => [seat, (index + roomId) % sorted.length]));
}

/** Plays every crew seat of a running round. Stops at the bell, or when the result is called. */
export function playCrew(
  feed: RoundFeed,
  crew: readonly CrewMember[],
  options: Pick<BotPlayerOptions, "onAction" | "onError"> = {},
): () => void {
  const roomId = Number(feed.snapshot.roomId ?? 0n);
  const botSeats = new Set(crew.map(({ seat }) => seat));
  const roles = crewRoles(roomId, [...botSeats]);
  const bots = crew.map(({ seat, keypair }) => {
    const role = roles.get(seat)!;
    return new BotPlayer({
      ...options,
      feed,
      seat,
      signer: createKeypairSigner(keypair),
      difficulty: BOT_DIFFICULTIES[(role + 1) % BOT_DIFFICULTIES.length]!,
      seed: roomId * 6 + seat,
      guarantees: guaranteesFor(role),
      botSeats,
    });
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    for (const bot of bots) bot.stop();
  };
  const unsubscribe = feed.onUpdate(({ room }) => {
    if (room && getRoomStateName(room.state) !== "running") stop();
  });
  return stop;
}
