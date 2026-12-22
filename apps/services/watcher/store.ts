import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types.js";
import {
  DEFAULT_STORE_MAX_RETRIES,
  DEFAULT_STORE_RETRY_BASE_MS,
  DEFAULT_STORE_TIMEOUT_MS,
} from "./config.js";
import { formatError, jsonLogger, type Logger } from "./logger.js";
import type { DbRoomStatus, PlayerResultWriteInput, RoomWriteInput } from "./results.js";

/** Maximum signed 64-bit PostgreSQL `bigint` value (`2^63 - 1`). */
export const PG_BIGINT_MAX = (1n << 63n) - 1n;
/** Maximum signed 32-bit PostgreSQL `integer` value (`2^31 - 1`). */
export const PG_INT_MAX = 2_147_483_647;
const ROOM_INDEX_PAGE_SIZE = 500;

export const ROOM_STATUS_ORDER: Readonly<Record<DbRoomStatus, number>> = {
  lobby: 0,
  running: 1,
  ended: 2,
  settled: 3,
};

const ALL_STATUSES: readonly DbRoomStatus[] = ["lobby", "running", "ended", "settled"];

/** Returns all non-settled statuses that may transition to `target` without regressing. */
export function allowedPriorStatuses(target: DbRoomStatus): DbRoomStatus[] {
  const targetRank = ROOM_STATUS_ORDER[target];
  return ALL_STATUSES.filter(
    (status) => status !== "settled" && ROOM_STATUS_ORDER[status] <= targetRank,
  );
}

export class StoreRangeError extends RangeError {
  constructor(
    readonly field: string,
    readonly value: string,
    message: string,
  ) {
    super(message);
    this.name = "StoreRangeError";
  }
}

export interface StoredRoomRecord {
  readonly id: bigint;
  readonly roomPda: string | null;
  readonly status: DbRoomStatus;
  readonly maxPlayers: number;
  readonly humans: number;
  readonly bots: number;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly winner: string | null;
  readonly startSlot: bigint | null;
  readonly endSlot: bigint | null;
  readonly commitSignatures: readonly string[];
}

export interface UpsertRoomResult {
  readonly applied: boolean;
  readonly status: DbRoomStatus;
  readonly reason?: "already_settled" | "status_regression" | "concurrent_update";
}

export interface WatcherStore {
  loadRoomsIndex(): Promise<StoredRoomRecord[]>;
  getRoom(roomId: bigint): Promise<StoredRoomRecord | null>;
  upsertRoom(room: RoomWriteInput): Promise<UpsertRoomResult>;
  saveRoomWithResults(
    room: RoomWriteInput,
    results: readonly PlayerResultWriteInput[],
  ): Promise<UpsertRoomResult>;
}

export interface SupabaseWatcherStoreOptions {
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly retryBaseMs?: number;
  readonly logger?: Logger;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly sleepImpl?: (ms: number) => Promise<void>;
  readonly client?: SupabaseClient<Database>;
}

export function createTimeoutFetch(
  timeoutMs: number,
  baseFetch: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    return baseFetch(input, { ...init, signal });
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validateBigIntColumn(field: string, value: bigint, logger: Logger): string {
  if (value < 0n || value > PG_BIGINT_MAX) {
    const str = value.toString(10);
    logger.error({
      event: "store_value_out_of_range",
      field,
      value: str,
      min: "0",
      max: PG_BIGINT_MAX.toString(10),
    });
    throw new StoreRangeError(
      field,
      str,
      `Column ${field} value ${str} exceeds PostgreSQL bigint range [0, ${PG_BIGINT_MAX.toString(10)}]`,
    );
  }
  return value.toString(10);
}

function validateIntColumn(
  field: string,
  value: number,
  min: number,
  max: number,
  logger: Logger,
): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    logger.error({
      event: "store_value_out_of_range",
      field,
      value: String(value),
      min: String(min),
      max: String(max),
    });
    throw new StoreRangeError(
      field,
      String(value),
      `Column ${field} value ${String(value)} is outside valid integer range [${min}, ${max}]`,
    );
  }
  return value;
}

function isDbRoomStatus(value: unknown): value is DbRoomStatus {
  return value === "lobby" || value === "running" || value === "ended" || value === "settled";
}

function parseOptionalBigInt(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return null;
}

function parseStoredRoom(raw: Record<string, unknown>): StoredRoomRecord | null {
  const id = parseOptionalBigInt(raw.id);
  if (id === null || !isDbRoomStatus(raw.status)) {
    return null;
  }
  return {
    id,
    roomPda: typeof raw.room_pda === "string" ? raw.room_pda : null,
    status: raw.status,
    maxPlayers: typeof raw.max_players === "number" ? raw.max_players : 6,
    humans: typeof raw.humans === "number" ? raw.humans : 0,
    bots: typeof raw.bots === "number" ? raw.bots : 0,
    startedAt: typeof raw.started_at === "string" ? raw.started_at : null,
    endedAt: typeof raw.ended_at === "string" ? raw.ended_at : null,
    winner: typeof raw.winner === "string" ? raw.winner : null,
    startSlot: parseOptionalBigInt(raw.start_slot),
    endSlot: parseOptionalBigInt(raw.end_slot),
    commitSignatures: Array.isArray(raw.commit_signatures)
      ? raw.commit_signatures.filter((s): s is string => typeof s === "string")
      : [],
  };
}

function mergeUniqueStrings(
  existing: readonly string[],
  incoming: readonly string[],
): string[] {
  const seen = new Set<string>(existing);
  for (const entry of incoming) {
    if (entry.length > 0) seen.add(entry);
  }
  return [...seen];
}

function validateRoomInput(room: RoomWriteInput, logger: Logger): Record<string, unknown> {
  const idStr = validateBigIntColumn("rooms.id", room.id, logger);
  const maxPlayers = validateIntColumn("rooms.max_players", room.maxPlayers, 1, 6, logger);
  const humans = validateIntColumn("rooms.humans", room.humans, 0, maxPlayers, logger);
  const bots = validateIntColumn("rooms.bots", room.bots, 0, maxPlayers, logger);
  if (humans + bots > maxPlayers) {
    logger.error({
      event: "store_value_out_of_range",
      field: "rooms.humans+bots",
      value: String(humans + bots),
      max: String(maxPlayers),
    });
    throw new StoreRangeError(
      "rooms.humans+bots",
      String(humans + bots),
      `humans (${humans}) + bots (${bots}) exceeds max_players (${maxPlayers})`,
    );
  }
  const startSlot =
    room.startSlot === null ? null : validateBigIntColumn("rooms.start_slot", room.startSlot, logger);
  const endSlot =
    room.endSlot === null ? null : validateBigIntColumn("rooms.end_slot", room.endSlot, logger);

  return {
    id: idStr,
    room_pda: room.roomPda,
    status: room.status,
    max_players: maxPlayers,
    humans,
    bots,
    started_at: room.startedAt,
    ended_at: room.endedAt,
    winner: room.winner,
    start_slot: startSlot,
    end_slot: endSlot,
    commit_signatures: [...new Set(room.commitSignatures)],
  };
}

function validateResultInput(
  row: PlayerResultWriteInput,
  logger: Logger,
): Record<string, unknown> {
  const roomId = validateBigIntColumn("results.room_id", row.roomId, logger);
  const baseIdx = validateIntColumn("results.base_idx", row.baseIdx, 0, 5, logger);
  const rank = validateIntColumn("results.rank", row.rank, 1, 6, logger);
  const netWorth = validateBigIntColumn("results.net_worth", row.netWorthMilli, logger);
  const finalCash = validateBigIntColumn("results.final_cash", row.finalCashMilli, logger);
  const steals = validateIntColumn("results.steals", row.steals, 0, PG_INT_MAX, logger);
  const stolenFrom = validateIntColumn("results.stolen_from", row.stolenFrom, 0, PG_INT_MAX, logger);
  const tags = validateIntColumn("results.tags", row.tags, 0, PG_INT_MAX, logger);
  const biggestSteal = validateBigIntColumn(
    "results.biggest_steal_value",
    row.biggestStealValueMilli,
    logger,
  );
  const creaturesCashedOut = validateIntColumn(
    "results.creatures_cashed_out",
    row.creaturesCashedOut,
    0,
    PG_INT_MAX,
    logger,
  );

  if (row.mvpCreature !== null) {
    const bv = BigInt(row.mvpCreature.bank_value);
    validateBigIntColumn("results.mvp_creature.bank_value", bv, logger);
  }

  return {
    room_id: roomId,
    player_pubkey: row.playerPubkey,
    display_name: row.displayName,
    base_idx: baseIdx,
    is_bot: row.isBot,
    rank,
    net_worth: netWorth,
    final_cash: finalCash,
    steals,
    stolen_from: stolenFrom,
    tags,
    biggest_steal_value: biggestSteal,
    creatures_cashed_out: creaturesCashedOut,
    cashed_out_assets: [...new Set(row.cashedOutAssets)],
    mvp_creature: row.mvpCreature,
  };
}

interface PostgrestErrorLike {
  readonly code?: string;
  readonly message?: string;
  readonly status?: number;
}

function isRetriableStoreError(err: unknown): boolean {
  if (err instanceof StoreRangeError) return false;
  if (err && typeof err === "object") {
    const pg = err as PostgrestErrorLike;
    if (typeof pg.status === "number") {
      if (pg.status === 429 || pg.status >= 500) return true;
      if (pg.status >= 400 && pg.status < 500) return false;
    }
    if (typeof pg.code === "string") {
      // Postgres 22xxx (data exception), 23xxx (integrity constraint), 42xxx (syntax/auth) are non-retriable.
      if (/^(22|23|42|PGRST1|PGRST2)/.test(pg.code)) return false;
      // Connection / operator / PGRST0xx / PGRST3xx transient errors are retriable.
      if (/^(08|53|57|PGRST0|PGRST3)/.test(pg.code)) return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/(401|403|invalid api key|jwt|permission denied|violates check constraint)/i.test(msg)) {
    return false;
  }
  return true;
}

const ROOM_SELECT_COLS =
  "id::text,room_pda,status,max_players,humans,bots,started_at,ended_at,winner,start_slot::text,end_slot::text,commit_signatures";

/**
 * Idempotent Supabase store for `public.rooms` and `public.results`.
 *
 * Guarantees:
 * - `rooms` is always written before `results`.
 * - Status transitions are monotonic (`lobby` -> `running` -> `ended` -> `settled`),
 *   enforced both before write and via atomic conditional PostgREST filters so concurrent
 *   watchers cannot regress status or overwrite settled rows.
 * - Crash-safe settlement writes `rooms(ended)` -> `results` -> `rooms(settled)` so a
 *   crash before `results` land is automatically retried on restart.
 * - BigInt / u64 columns are serialized as canonical decimal strings without precision loss
 *   and rejected with a clear log if they exceed PostgreSQL `bigint` (`2^63 - 1`).
 */
export class SupabaseWatcherStore implements WatcherStore {
  private readonly client: SupabaseClient<Database>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly logger: Logger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly secrets: readonly string[];

  constructor(
    supabaseUrl: string,
    serviceRoleKey: string,
    options: SupabaseWatcherStoreOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_STORE_MAX_RETRIES;
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_STORE_RETRY_BASE_MS;
    this.logger = options.logger ?? jsonLogger;
    this.sleep = options.sleepImpl ?? defaultSleep;
    this.secrets = [serviceRoleKey];

    if (options.client) {
      this.client = options.client;
      return;
    }

    this.client = createClient<Database>(supabaseUrl, serviceRoleKey, {
      db: {
        retry: false,
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: createTimeoutFetch(this.timeoutMs, options.fetchImpl ?? globalThis.fetch),
      },
    });
  }

  private async withRetry<T>(opName: string, fn: () => Promise<T>): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const retriable = isRetriableStoreError(err);
        if (!retriable || attempt === this.maxRetries) {
          this.logger.error({
            event: "store_operation_failed",
            op: opName,
            attempt: attempt + 1,
            retriable,
            error: formatError(err, this.secrets),
          });
          if (err instanceof StoreRangeError) {
            throw err;
          }
          throw new Error(`${opName} failed: ${formatError(err, this.secrets)}`);
        }
        const delayMs = this.retryBaseMs * Math.pow(2, attempt);
        this.logger.warn({
          event: "store_operation_retry",
          op: opName,
          attempt: attempt + 1,
          delayMs,
          error: formatError(err, this.secrets),
        });
        await this.sleep(delayMs);
      }
    }
    throw new Error(`${opName} failed: ${formatError(lastErr, this.secrets)}`);
  }

  private throwIfError(
    opName: string,
    error: { code?: string; message: string; details?: string | null } | null,
    status?: number,
  ): void {
    if (!error) return;
    const wrapped = new Error(`${opName}: ${formatError(error.message, this.secrets)}`) as Error & {
      code?: string;
      status?: number;
    };
    wrapped.code = error.code;
    wrapped.status = status;
    throw wrapped;
  }

  async loadRoomsIndex(): Promise<StoredRoomRecord[]> {
    return this.withRetry("loadRoomsIndex", async () => {
      const records: StoredRoomRecord[] = [];
      let offset = 0;
      for (;;) {
        const to = offset + ROOM_INDEX_PAGE_SIZE - 1;
        const res = await this.client
          .from("rooms")
          .select(ROOM_SELECT_COLS)
          .order("id", { ascending: true })
          .range(offset, to)
          .abortSignal(AbortSignal.timeout(this.timeoutMs));

        this.throwIfError("loadRoomsIndex", res.error, res.status);
        const rows = (res.data ?? []) as unknown as Record<string, unknown>[];
        for (const raw of rows) {
          const parsed = parseStoredRoom(raw);
          if (parsed) records.push(parsed);
        }
        if (rows.length < ROOM_INDEX_PAGE_SIZE) {
          break;
        }
        offset += ROOM_INDEX_PAGE_SIZE;
      }
      return records;
    });
  }

  async getRoom(roomId: bigint): Promise<StoredRoomRecord | null> {
    const idStr = validateBigIntColumn("rooms.id", roomId, this.logger);
    return this.withRetry("getRoom", async () => this.fetchRoomOnce(idStr));
  }

  private async fetchRoomOnce(idStr: string): Promise<StoredRoomRecord | null> {
    // PostgREST accepts decimal string ids for bigint equality checks without JS number precision loss.
    const res = await this.client
      .from("rooms")
      .select(ROOM_SELECT_COLS)
      .eq("id", idStr as unknown as number)
      .abortSignal(AbortSignal.timeout(this.timeoutMs))
      .maybeSingle();

    this.throwIfError("getRoom", res.error, res.status);
    if (!res.data) return null;
    return parseStoredRoom(res.data as unknown as Record<string, unknown>);
  }

  async upsertRoom(room: RoomWriteInput): Promise<UpsertRoomResult> {
    const payload = validateRoomInput(room, this.logger);
    const idStr = payload.id as string;

    return this.withRetry("upsertRoom", async () => {
      const existing = await this.fetchRoomOnce(idStr);

      if (!existing) {
        // Insert with ignoreDuplicates so a concurrent writer's newer row is never clobbered.
        const insertRes = await this.client
          .from("rooms")
          .upsert(payload as unknown as Database["public"]["Tables"]["rooms"]["Insert"], {
            onConflict: "id",
            ignoreDuplicates: true,
          })
          .select("id::text,status")
          .abortSignal(AbortSignal.timeout(this.timeoutMs));

        this.throwIfError("upsertRoom.insert", insertRes.error, insertRes.status);
        const inserted = (insertRes.data ?? []) as unknown as Record<string, unknown>[];
        if (inserted.length > 0) {
          return { applied: true, status: room.status };
        }
        // Another watcher inserted concurrently; re-read and apply conditional update below.
        const raced = await this.fetchRoomOnce(idStr);
        if (!raced) {
          return { applied: false, status: room.status, reason: "concurrent_update" };
        }
        return this.applyConditionalRoomUpdate(raced, room, payload, idStr);
      }

      return this.applyConditionalRoomUpdate(existing, room, payload, idStr);
    });
  }

  private async applyConditionalRoomUpdate(
    existing: StoredRoomRecord,
    incoming: RoomWriteInput,
    validatedPayload: Record<string, unknown>,
    idStr: string,
  ): Promise<UpsertRoomResult> {
    if (existing.status === "settled") {
      return { applied: false, status: "settled", reason: "already_settled" };
    }
    if (ROOM_STATUS_ORDER[incoming.status] < ROOM_STATUS_ORDER[existing.status]) {
      return { applied: false, status: existing.status, reason: "status_regression" };
    }

    const mergedSigs = mergeUniqueStrings(existing.commitSignatures, incoming.commitSignatures);
    const updatePatch: Record<string, unknown> = {
      room_pda: incoming.roomPda,
      status: incoming.status,
      max_players: validatedPayload.max_players,
      humans: validatedPayload.humans,
      bots: validatedPayload.bots,
      started_at: existing.startedAt ?? incoming.startedAt,
      ended_at: existing.endedAt ?? incoming.endedAt,
      winner: incoming.winner ?? existing.winner,
      start_slot:
        existing.startSlot !== null
          ? existing.startSlot.toString(10)
          : (validatedPayload.start_slot as string | null),
      end_slot:
        validatedPayload.end_slot !== null
          ? (validatedPayload.end_slot as string)
          : existing.endSlot !== null
            ? existing.endSlot.toString(10)
            : null,
      commit_signatures: mergedSigs,
    };

    const allowedPrev = allowedPriorStatuses(incoming.status);
    const updateRes = await this.client
      .from("rooms")
      .update(updatePatch as unknown as Database["public"]["Tables"]["rooms"]["Update"])
      .eq("id", idStr as unknown as number)
      .in("status", allowedPrev)
      .select("id::text,status")
      .abortSignal(AbortSignal.timeout(this.timeoutMs));

    this.throwIfError("upsertRoom.update", updateRes.error, updateRes.status);
    const updated = (updateRes.data ?? []) as unknown as Record<string, unknown>[];
    if (updated.length === 0) {
      const latest = await this.fetchRoomOnce(idStr);
      if (latest?.status === "settled") {
        return { applied: false, status: "settled", reason: "already_settled" };
      }
      if (latest && ROOM_STATUS_ORDER[incoming.status] < ROOM_STATUS_ORDER[latest.status]) {
        return { applied: false, status: latest.status, reason: "status_regression" };
      }
      return {
        applied: false,
        status: latest?.status ?? existing.status,
        reason: "concurrent_update",
      };
    }

    return { applied: true, status: incoming.status };
  }

  async saveRoomWithResults(
    room: RoomWriteInput,
    results: readonly PlayerResultWriteInput[],
  ): Promise<UpsertRoomResult> {
    // Validate everything upfront so partial writes never happen on out-of-range inputs.
    validateRoomInput(room, this.logger);
    const validatedResults = results.map((row) => {
      if (row.roomId !== room.id) {
        throw new StoreRangeError(
          "results.room_id",
          row.roomId.toString(10),
          `Result roomId ${row.roomId.toString(10)} does not match room id ${room.id.toString(10)}`,
        );
      }
      return validateResultInput(row, this.logger);
    });

    if (validatedResults.length === 0) {
      return this.upsertRoom(room);
    }

    // Step 1: ensure `rooms` parent row exists BEFORE writing `results`.
    // When settling, first write `ended` so a crash before `results` finish stays recoverable
    // on restart, then write `results`, then seal `rooms` as `settled`.
    const preResultRoom: RoomWriteInput =
      room.status === "settled" ? { ...room, status: "ended" } : room;

    const preResult = await this.upsertRoom(preResultRoom);
    if (!preResult.applied && preResult.reason === "already_settled") {
      return preResult;
    }
    if (!preResult.applied && preResult.reason === "status_regression") {
      return preResult;
    }

    // Step 2: double-check the room was not settled concurrently before writing results.
    const idStr = room.id.toString(10);
    await this.withRetry("upsertResults", async () => {
      const current = await this.fetchRoomOnce(idStr);
      if (current?.status === "settled") {
        return;
      }
      const res = await this.client
        .from("results")
        .upsert(
          validatedResults as unknown as Database["public"]["Tables"]["results"]["Insert"][],
          { onConflict: "room_id,player_pubkey" },
        )
        .abortSignal(AbortSignal.timeout(this.timeoutMs));

      this.throwIfError("upsertResults", res.error, res.status);
    });

    // Step 3: if final target status is `settled`, atomically transition `rooms` to `settled`.
    if (room.status === "settled") {
      return this.upsertRoom(room);
    }

    return preResult;
  }
}
