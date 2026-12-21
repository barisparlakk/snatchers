/**
 * Server-side Supabase REST reader for the landing page.
 *
 * Reads only the public read-only views `public_rooms` and `leaderboard_daily`
 * (columns defined in `apps/services/supabase/database.types.ts`) when both
 * `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are present.
 * Never invents rooms, players, or numbers when unconfigured, empty, or failed.
 */

export const SUPABASE_REVALIDATE_SECONDS = 30;
export const SUPABASE_TIMEOUT_MS = 2000;

export type OpenRoomStatus = "lobby" | "running";

export interface PublicRoomRow {
  readonly id: number;
  readonly status: OpenRoomStatus;
  readonly humans: number;
  readonly bots: number;
  readonly maxPlayers: number;
  readonly createdAt: string;
  readonly startedAt: string | null;
}

export interface LeaderboardDailyRow {
  readonly rank: number;
  readonly playerPubkey: string;
  readonly displayName: string | null;
  readonly roundsPlayed: number;
  readonly wins: number;
  readonly totalNetWorth: number;
  readonly totalSteals: number;
  readonly biggestStealValue: number;
}

export type FeedResult<T> =
  | { readonly state: "ok"; readonly items: readonly T[] }
  | { readonly state: "unconfigured"; readonly items: readonly [] }
  | { readonly state: "error"; readonly items: readonly [] };

export interface LandingDepotData {
  readonly rooms: FeedResult<PublicRoomRow>;
  readonly leaderboard: FeedResult<LeaderboardDailyRow>;
}

export interface SupabaseEnv {
  readonly [key: string]: string | undefined;
  readonly NEXT_PUBLIC_SUPABASE_URL?: string;
  readonly NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit & { next?: { revalidate?: number } },
) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNonNegativeInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isOpenRoomStatus(value: unknown): value is OpenRoomStatus {
  return value === "lobby" || value === "running";
}

/**
 * Validates and normalizes rows returned from `GET /rest/v1/public_rooms`.
 * Keeps only open rooms (`lobby` or `running`) with valid numeric fields.
 */
export function parsePublicRooms(payload: unknown): PublicRoomRow[] {
  if (!Array.isArray(payload)) return [];

  const parsed: PublicRoomRow[] = [];
  for (const item of payload) {
    if (!isRecord(item)) continue;

    const id = toNonNegativeInt(item.id);
    const humans = toNonNegativeInt(item.humans);
    const bots = toNonNegativeInt(item.bots);
    const maxPlayers = toNonNegativeInt(item.max_players);
    const createdAt = toNonEmptyString(item.created_at);

    if (
      id === null ||
      !isOpenRoomStatus(item.status) ||
      humans === null ||
      bots === null ||
      maxPlayers === null ||
      maxPlayers < 1 ||
      createdAt === null
    ) {
      continue;
    }

    const startedAt =
      item.started_at === null || item.started_at === undefined
        ? null
        : toNonEmptyString(item.started_at);

    parsed.push({
      id,
      status: item.status,
      humans,
      bots,
      maxPlayers,
      createdAt,
      startedAt,
    });
  }

  return parsed;
}

/**
 * Validates and normalizes rows returned from `GET /rest/v1/leaderboard_daily`.
 */
export function parseLeaderboardDaily(payload: unknown): LeaderboardDailyRow[] {
  if (!Array.isArray(payload)) return [];

  const parsed: LeaderboardDailyRow[] = [];
  for (let i = 0; i < payload.length; i += 1) {
    const item = payload[i];
    if (!isRecord(item)) continue;

    const playerPubkey = toNonEmptyString(item.player_pubkey);
    const roundsPlayed = toNonNegativeInt(item.rounds_played);
    const wins = toNonNegativeInt(item.wins);

    if (playerPubkey === null || roundsPlayed === null || wins === null) {
      continue;
    }

    const rank = toNonNegativeInt(item.rank) ?? parsed.length + 1;
    const totalNetWorth = toNonNegativeInt(item.total_net_worth) ?? 0;
    const totalSteals = toNonNegativeInt(item.total_steals) ?? 0;
    const biggestStealValue = toNonNegativeInt(item.biggest_steal_value) ?? 0;
    const displayName = toNonEmptyString(item.display_name);

    parsed.push({
      rank: rank > 0 ? rank : parsed.length + 1,
      playerPubkey,
      displayName,
      roundsPlayed,
      wins,
      totalNetWorth,
      totalSteals,
      biggestStealValue,
    });
  }

  return parsed.sort((a, b) => a.rank - b.rank);
}

/**
 * Shortens a base58 pubkey for compact display when `display_name` is absent.
 */
export function formatPlayerLabel(row: Pick<LeaderboardDailyRow, "displayName" | "playerPubkey">): string {
  if (row.displayName) return row.displayName;
  const key = row.playerPubkey.trim();
  if (key.length <= 10) return key;
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

/**
 * Formats milli-cash, the unit the database and the program store, as whole cash with commas
 * (e.g. `1240500` -> `"1,240"`).
 */
export function formatMilliCash(milli: number): string {
  if (!Number.isFinite(milli)) return "0";
  const whole = Math.trunc(Math.abs(milli) / 1000);
  const sign = milli < 0 && whole > 0 ? "-" : "";
  const digits = whole.toString();
  let out = "";
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) {
      out += ",";
    }
    out += digits[i];
  }
  return `${sign}${out}`;
}

async function fetchSupabaseRest<T>(
  url: string,
  anonKey: string,
  parser: (payload: unknown) => T[],
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<FeedResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        Accept: "application/json",
      },
      signal: controller.signal,
      next: { revalidate: SUPABASE_REVALIDATE_SECONDS },
    });

    if (!response.ok) {
      return { state: "error", items: [] };
    }

    const json: unknown = await response.json();
    if (!Array.isArray(json)) {
      return { state: "error", items: [] };
    }

    return { state: "ok", items: parser(json) };
  } catch {
    return { state: "error", items: [] };
  } finally {
    clearTimeout(timer);
  }
}

function getSupabaseConfig(env: SupabaseEnv): { url: string; anonKey: string } | null {
  const rawUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!rawUrl || !anonKey) return null;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return { url: rawUrl.replace(/\/+$/, ""), anonKey };
  } catch {
    return null;
  }
}

export async function fetchLandingDepotData(options?: {
  readonly env?: SupabaseEnv;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<LandingDepotData> {
  const env = options?.env ?? process.env;
  const config = getSupabaseConfig(env);

  if (!config) {
    return {
      rooms: { state: "unconfigured", items: [] },
      leaderboard: { state: "unconfigured", items: [] },
    };
  }

  const fetchImpl: FetchLike = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? SUPABASE_TIMEOUT_MS;

  const roomsUrl =
    `${config.url}/rest/v1/public_rooms` +
    `?select=id,status,humans,bots,max_players,created_at,started_at` +
    `&status=in.(lobby,running)&order=created_at.desc&limit=6`;

  const leaderboardUrl =
    `${config.url}/rest/v1/leaderboard_daily` +
    `?select=rank,player_pubkey,display_name,rounds_played,wins,total_net_worth,total_steals,biggest_steal_value` +
    `&order=rank.asc&limit=5`;

  const [rooms, leaderboard] = await Promise.all([
    fetchSupabaseRest(roomsUrl, config.anonKey, parsePublicRooms, fetchImpl, timeoutMs),
    fetchSupabaseRest(
      leaderboardUrl,
      config.anonKey,
      parseLeaderboardDaily,
      fetchImpl,
      timeoutMs,
    ),
  ]);

  return { rooms, leaderboard };
}
