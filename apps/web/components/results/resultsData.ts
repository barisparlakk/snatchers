import {
  MUTATION_BY_ID,
  RARITY_BY_ID,
  SPECIES_BY_ID,
  type MutationDef,
  type RarityDef,
  type SpeciesDef,
} from "shared";
import { groupDigits } from "../../lib/assets/sol";
import type { FetchLike, SupabaseEnv } from "../landing/supabaseData";

/**
 * Server-side reader for one round, from the public views `public_rooms` (status, commit
 * signatures) and `public_room_results` (one row per player) with the anon key.
 *
 * Money columns are milli-cash, the unit `PlayerState.cash` uses onchain (1000 = 1 cash). The
 * migrations don't state a unit; the seed rows (net worth 1,420,000 for a won round) only make
 * sense as milli-cash.
 */

export const RESULTS_REVALIDATE_SECONDS = 15;
export const RESULTS_TIMEOUT_MS = 4_000;

const MAX_BIGINT = (1n << 63n) - 1n;
const MILLI_PER_CASH = 1_000n;

export type RoomStatus = "lobby" | "running" | "ended" | "settled";

export interface RoomSummary {
  readonly id: string;
  readonly status: RoomStatus;
  readonly endedAt: string | null;
  readonly commitSignatures: readonly string[];
}

export interface MvpCreature {
  readonly species: SpeciesDef;
  readonly rarity: RarityDef;
  readonly mutation: MutationDef;
  readonly bankValueMilli: bigint;
}

export interface PlayerResult {
  readonly playerPubkey: string;
  readonly displayName: string | null;
  readonly baseIdx: number | null;
  readonly isBot: boolean;
  readonly rank: number | null;
  readonly netWorthMilli: bigint;
  readonly steals: number;
  readonly stolenFrom: number;
  readonly biggestStealMilli: bigint;
  readonly mvpCreature: MvpCreature | null;
}

export type RoundResults =
  | { readonly state: "ok"; readonly room: RoomSummary; readonly players: readonly PlayerResult[] }
  /** The round has not finished, or finished and has no rows yet. */
  | { readonly state: "pending"; readonly room: RoomSummary }
  | { readonly state: "not-found" }
  | { readonly state: "unconfigured" }
  | { readonly state: "error" };

/** Accepts only a canonical room number that fits the database column. */
export function parseRoomId(param: string): string | null {
  if (!/^(0|[1-9]\d{0,18})$/.test(param)) return null;
  return BigInt(param) <= MAX_BIGINT ? param : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a non-negative bigint column sent as text or as a safe JSON number. */
function toBigInt(value: unknown): bigint | null {
  if (typeof value === "string" && /^\d{1,19}$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return null;
}

function toCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function toText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRoomStatus(value: unknown): value is RoomStatus {
  return value === "lobby" || value === "running" || value === "ended" || value === "settled";
}

function lookUp<T>(table: Readonly<Record<number, T>>, id: unknown): T | null {
  return typeof id === "number" && Object.hasOwn(table, id) ? (table[id] ?? null) : null;
}

/** Parses `{ species, rarity, mutation, bank_value }`. Returns `null` for anything else. */
export function parseMvpCreature(value: unknown): MvpCreature | null {
  if (!isRecord(value)) return null;
  const species = lookUp<SpeciesDef>(SPECIES_BY_ID, value.species);
  const rarity = lookUp<RarityDef>(RARITY_BY_ID, value.rarity);
  const mutation = lookUp<MutationDef>(MUTATION_BY_ID, value.mutation);
  const bankValueMilli = toBigInt(value.bank_value);
  if (!species || !rarity || !mutation || bankValueMilli === null) return null;
  return { species, rarity, mutation, bankValueMilli };
}

export function parseRoom(value: unknown): RoomSummary | null {
  if (!isRecord(value)) return null;
  const id = toBigInt(value.id);
  if (id === null || !isRoomStatus(value.status)) return null;
  return {
    id: id.toString(10),
    status: value.status,
    endedAt: toText(value.ended_at),
    commitSignatures: Array.isArray(value.commit_signatures)
      ? value.commit_signatures.map(toText).filter((entry) => entry !== null)
      : [],
  };
}

function parsePlayer(value: unknown): PlayerResult | null {
  if (!isRecord(value)) return null;
  const playerPubkey = toText(value.player_pubkey);
  const netWorthMilli = toBigInt(value.net_worth);
  const biggestStealMilli = toBigInt(value.biggest_steal_value);
  const steals = toCount(value.steals);
  const stolenFrom = toCount(value.stolen_from);
  if (
    playerPubkey === null ||
    typeof value.is_bot !== "boolean" ||
    netWorthMilli === null ||
    biggestStealMilli === null ||
    steals === null ||
    stolenFrom === null
  ) {
    return null;
  }
  return {
    playerPubkey,
    displayName: toText(value.display_name),
    baseIdx: toCount(value.base_idx),
    isBot: value.is_bot,
    rank: toCount(value.rank),
    netWorthMilli,
    steals,
    stolenFrom,
    biggestStealMilli,
    mvpCreature: parseMvpCreature(value.mvp_creature),
  };
}

/**
 * Parses every player row and sorts by net worth, using the stored rank for ties. One unreadable
 * row makes the whole result `null`: a ranking with a missing player would be wrong.
 */
export function parsePlayers(payload: unknown): PlayerResult[] | null {
  if (!Array.isArray(payload)) return null;
  const players: PlayerResult[] = [];
  for (const row of payload) {
    const player = parsePlayer(row);
    if (!player) return null;
    players.push(player);
  }
  return players.sort((a, b) => {
    if (a.netWorthMilli !== b.netWorthMilli) return a.netWorthMilli > b.netWorthMilli ? -1 : 1;
    return (a.rank ?? Infinity) === (b.rank ?? Infinity)
      ? a.playerPubkey.localeCompare(b.playerPubkey)
      : (a.rank ?? Infinity) - (b.rank ?? Infinity);
  });
}

export interface RoundHighlights {
  /** Players sharing the highest single steal. Empty when nothing was stolen. */
  readonly biggestSteal: { readonly by: readonly PlayerResult[]; readonly valueMilli: bigint };
  readonly mostStolenFrom: { readonly players: readonly PlayerResult[]; readonly count: number };
  readonly mvp: { readonly player: PlayerResult; readonly creature: MvpCreature } | null;
}

export function getHighlights(players: readonly PlayerResult[]): RoundHighlights {
  let topSteal = 0n;
  let topLosses = 0;
  let mvp: RoundHighlights["mvp"] = null;
  for (const player of players) {
    if (player.biggestStealMilli > topSteal) topSteal = player.biggestStealMilli;
    topLosses = Math.max(topLosses, player.stolenFrom);
    const creature = player.mvpCreature;
    if (creature && (!mvp || creature.bankValueMilli > mvp.creature.bankValueMilli)) {
      mvp = { player, creature };
    }
  }
  return {
    biggestSteal: {
      by: topSteal > 0n ? players.filter((p) => p.biggestStealMilli === topSteal) : [],
      valueMilli: topSteal,
    },
    mostStolenFrom: {
      players: topLosses > 0 ? players.filter((p) => p.stolenFrom === topLosses) : [],
      count: topLosses,
    },
    mvp,
  };
}

/** Formats milli-cash as whole cash, rounded down like the in-game HUD. */
export function formatMilliCash(milli: bigint): string {
  return groupDigits(milli / MILLI_PER_CASH);
}

export async function fetchRoundResults(
  roomId: string,
  options: {
    readonly env?: SupabaseEnv;
    readonly fetchImpl?: FetchLike;
    readonly timeoutMs?: number;
  } = {},
): Promise<RoundResults> {
  const env = options.env ?? process.env;
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const baseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (!anonKey || !baseUrl || !/^https?:\/\//.test(baseUrl)) return { state: "unconfigured" };

  const fetchImpl: FetchLike = options.fetchImpl ?? fetch;
  const read = async (view: string, query: string): Promise<unknown[]> => {
    const response = await fetchImpl(`${baseUrl}/rest/v1/${view}?${query}`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? RESULTS_TIMEOUT_MS),
      next: { revalidate: RESULTS_REVALIDATE_SECONDS },
    });
    if (!response.ok) throw new Error(`${view} answered ${response.status}`);
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) throw new Error(`${view} did not return rows`);
    return payload;
  };

  try {
    // Bigint columns are read as text so large values keep every digit.
    const [rooms, rows] = await Promise.all([
      read("public_rooms", `select=id::text,status,ended_at,commit_signatures&id=eq.${roomId}`),
      read(
        "public_room_results",
        "select=player_pubkey,display_name,base_idx,is_bot,rank,net_worth::text,steals," +
          `stolen_from,biggest_steal_value::text,mvp_creature&room_id=eq.${roomId}`,
      ),
    ]);
    if (rooms.length === 0) return { state: "not-found" };

    const room = parseRoom(rooms[0]);
    const players = parsePlayers(rows);
    if (!room || !players) return { state: "error" };
    const finished = room.status === "ended" || room.status === "settled";
    return finished && players.length > 0
      ? { state: "ok", room, players }
      : { state: "pending", room };
  } catch {
    return { state: "error" };
  }
}
