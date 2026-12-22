import { describe, expect, it, vi } from "vitest";
import { createJsonLogger } from "./logger.js";
import type { PlayerResultWriteInput, RoomWriteInput } from "./results.js";
import {
  PG_BIGINT_MAX,
  StoreRangeError,
  SupabaseWatcherStore,
} from "./store.js";

interface FakeDbState {
  rooms: Map<string, Record<string, unknown>>;
  results: Map<string, Record<string, unknown>>;
  writeLog: string[];
  failNextRequests: number;
  statusToFailWith: number;
}

/**
 * Recorded PostgREST-shaped HTTP fetch fake for `public.rooms` and `public.results`.
 * Enforces primary keys, FK `results.room_id -> rooms.id`, `on_conflict` upsert/ignore,
 * conditional filters (`id=eq.X`, `status=in.(...)`), `col::text` projections, and
 * PostgreSQL `bigint` signed 64-bit bounds.
 */
function createFakePostgrestFetch(state: FakeDbState): typeof globalThis.fetch {
  const toResponse = (status: number, body: unknown): Response =>
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const projectRow = (row: Record<string, unknown>, selectParam: string | null) => {
    if (!selectParam || selectParam === "*") return { ...row };
    const out: Record<string, unknown> = {};
    for (const rawCol of selectParam.split(",")) {
      const [col, cast] = rawCol.trim().split("::");
      if (!col) continue;
      const value = row[col];
      out[col] = cast === "text" && value !== null && value !== undefined ? String(value) : value;
    }
    return out;
  };

  const matchesFilters = (row: Record<string, unknown>, params: URLSearchParams): boolean => {
    for (const [key, val] of params.entries()) {
      if (key === "select" || key === "on_conflict" || key === "order") continue;
      if (val.startsWith("eq.")) {
        if (String(row[key]) !== val.slice(3)) return false;
      } else if (val.startsWith("in.(") && val.endsWith(")")) {
        const allowed = val
          .slice(4, -1)
          .split(",")
          .map((s) => s.trim());
        if (!allowed.includes(String(row[key]))) return false;
      }
    }
    return true;
  };

  return async (input, init) => {
    if (state.failNextRequests > 0) {
      state.failNextRequests--;
      return toResponse(state.statusToFailWith, {
        code: "53300",
        message: "database temporarily unavailable",
      });
    }

    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const prefer = headers.get("prefer") ?? "";
    const accept = headers.get("accept") ?? "";
    const table = url.pathname.split("/rest/v1/")[1]?.split("?")[0];

    if (table !== "rooms" && table !== "results") {
      return toResponse(404, { code: "PGRST205", message: `Unknown table ${String(table)}` });
    }

    if (method === "GET") {
      const store = table === "rooms" ? state.rooms : state.results;
      let rows = [...store.values()].filter((row) => matchesFilters(row, url.searchParams));
      if (url.searchParams.get("order") === "id.asc") {
        rows.sort((a, b) => (BigInt(String(a.id)) < BigInt(String(b.id)) ? -1 : 1));
      }
      const rangeHeader = headers.get("range");
      if (rangeHeader) {
        const match = /^(\d+)-(\d+)$/.exec(rangeHeader);
        if (match) {
          rows = rows.slice(Number(match[1]), Number(match[2]) + 1);
        }
      }
      const projected = rows.map((row) => projectRow(row, url.searchParams.get("select")));
      if (accept.includes("application/vnd.pgrst.object+json")) {
        if (projected.length === 0) {
          return toResponse(406, { code: "PGRST116", message: "The result contains 0 rows" });
        }
        return toResponse(200, projected[0]);
      }
      return toResponse(200, projected);
    }

    const bodyRaw = typeof init?.body === "string" ? init.body : "";
    const parsedBody = bodyRaw ? (JSON.parse(bodyRaw) as unknown) : null;

    if (method === "POST") {
      const incomingRows = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
      const ignoreDuplicates = prefer.includes("resolution=ignore-duplicates");
      const mergeDuplicates = prefer.includes("resolution=merge-duplicates");
      const returned: Record<string, unknown>[] = [];

      for (const raw of incomingRows as Record<string, unknown>[]) {
        if (table === "rooms") {
          const id = String(raw.id);
          const idBig = BigInt(id);
          if (idBig < 0n || idBig > PG_BIGINT_MAX) {
            return toResponse(400, { code: "22003", message: "bigint out of range" });
          }
          const exists = state.rooms.has(id);
          if (exists && ignoreDuplicates) {
            continue;
          }
          if (exists && !mergeDuplicates) {
            return toResponse(409, { code: "23505", message: "duplicate key value violates unique constraint" });
          }
          const stored = { ...raw, id };
          state.rooms.set(id, stored);
          state.writeLog.push(`rooms:insert:${id}:${String(raw.status)}`);
          returned.push(stored);
        } else {
          const roomId = String(raw.room_id);
          if (!state.rooms.has(roomId)) {
            return toResponse(409, {
              code: "23503",
              message: "insert or update on table results violates foreign key constraint results_room_id_fkey",
            });
          }
          const key = `${roomId}:${String(raw.player_pubkey)}`;
          const exists = state.results.has(key);
          if (exists && ignoreDuplicates) {
            continue;
          }
          if (exists && !mergeDuplicates) {
            return toResponse(409, { code: "23505", message: "duplicate result" });
          }
          const stored = { ...raw, room_id: roomId };
          state.results.set(key, stored);
          state.writeLog.push(`results:upsert:${key}:nw=${String(raw.net_worth)}`);
          returned.push(stored);
        }
      }

      if (prefer.includes("return=representation")) {
        return toResponse(
          201,
          returned.map((row) => projectRow(row, url.searchParams.get("select"))),
        );
      }
      return toResponse(201, null);
    }

    if (method === "PATCH") {
      const patch = parsedBody as Record<string, unknown>;
      const store = table === "rooms" ? state.rooms : state.results;
      const updated: Record<string, unknown>[] = [];
      for (const [key, row] of store.entries()) {
        if (!matchesFilters(row, url.searchParams)) continue;
        const next = { ...row, ...patch };
        store.set(key, next);
        state.writeLog.push(`${table}:update:${key}:${String(next.status ?? "")}`);
        updated.push(next);
      }
      if (prefer.includes("return=representation")) {
        return toResponse(
          200,
          updated.map((row) => projectRow(row, url.searchParams.get("select"))),
        );
      }
      return toResponse(204, null);
    }

    return toResponse(405, { message: "method not allowed" });
  };
}

function makeFakeState(): FakeDbState {
  return {
    rooms: new Map(),
    results: new Map(),
    writeLog: [],
    failNextRequests: 0,
    statusToFailWith: 503,
  };
}

function makeRoom(overrides: Partial<RoomWriteInput> = {}): RoomWriteInput {
  return {
    id: 10n,
    roomPda: "Room101111111111111111111111111111111111111",
    status: "lobby",
    maxPlayers: 4,
    humans: 1,
    bots: 3,
    startedAt: null,
    endedAt: null,
    winner: null,
    startSlot: null,
    endSlot: null,
    commitSignatures: [],
    ...overrides,
  };
}

function makeResult(overrides: Partial<PlayerResultWriteInput> = {}): PlayerResultWriteInput {
  return {
    roomId: 10n,
    playerPubkey: "Player1111111111111111111111111111111111111",
    displayName: null,
    baseIdx: 0,
    isBot: false,
    rank: 1,
    netWorthMilli: 500_000n,
    finalCashMilli: 220_000n,
    steals: 2,
    stolenFrom: 1,
    tags: 1,
    biggestStealValueMilli: 140_000n,
    creaturesCashedOut: 0,
    cashedOutAssets: [],
    mvpCreature: { species: 7, rarity: 0, mutation: 0, bank_value: 140_000 },
    ...overrides,
  };
}

describe("SupabaseWatcherStore (against recorded PostgREST-shaped fake)", () => {
  const SECRET = "sb_secret_test_key_do_not_log";
  const noopSleep = async () => undefined;

  it("writes rooms before results, enforces monotonic status, and never overwrites settled rows", async () => {
    const state = makeFakeState();
    const store = new SupabaseWatcherStore("http://127.0.0.1:54321", SECRET, {
      fetchImpl: createFakePostgrestFetch(state),
      sleepImpl: noopSleep,
      logger: createJsonLogger([SECRET]),
    });

    // Lobby -> Running
    expect((await store.upsertRoom(makeRoom({ status: "lobby" }))).applied).toBe(true);
    expect(
      (
        await store.upsertRoom(
          makeRoom({
            status: "running",
            startedAt: "2026-12-22T01:00:00.000Z",
            startSlot: 100n,
            endSlot: 6_100n,
          }),
        )
      ).applied,
    ).toBe(true);

    // Backwards transition (running -> lobby) must be refused
    const regressed = await store.upsertRoom(makeRoom({ status: "lobby" }));
    expect(regressed.applied).toBe(false);
    expect(regressed.reason).toBe("status_regression");
    expect((await store.getRoom(10n))?.status).toBe("running");

    // Settle with results: rooms(ended) -> results -> rooms(settled)
    const settledRes = await store.saveRoomWithResults(
      makeRoom({
        status: "settled",
        startedAt: "2026-12-22T01:00:00.000Z",
        endedAt: "2026-12-22T01:05:00.000Z",
        winner: "Player1111111111111111111111111111111111111",
        startSlot: 100n,
        endSlot: 6_100n,
        commitSignatures: ["5FinalizeSig11111111111111111111111111111111111111111111111111111"],
      }),
      [makeResult()],
    );
    expect(settledRes).toEqual({ applied: true, status: "settled" });

    // Confirm rooms write happened BEFORE results write
    const firstRoomIdx = state.writeLog.findIndex((entry) => entry.startsWith("rooms:"));
    const firstResultIdx = state.writeLog.findIndex((entry) => entry.startsWith("results:"));
    expect(firstRoomIdx).toBeGreaterThanOrEqual(0);
    expect(firstResultIdx).toBeGreaterThan(firstRoomIdx);

    // Attempt to overwrite settled room + results with stale/different data -> must be ignored
    const overwriteAttempt = await store.saveRoomWithResults(
      makeRoom({
        status: "ended",
        winner: "OtherPlayer11111111111111111111111111111111",
      }),
      [makeResult({ netWorthMilli: 1n })],
    );
    expect(overwriteAttempt.applied).toBe(false);
    expect(overwriteAttempt.reason).toBe("already_settled");

    const storedRoom = await store.getRoom(10n);
    expect(storedRoom?.status).toBe("settled");
    expect(storedRoom?.winner).toBe("Player1111111111111111111111111111111111111");
    expect(state.results.get("10:Player1111111111111111111111111111111111111")?.net_worth).toBe(
      "500000",
    );
  });

  it("retries transient DB outages with backoff and succeeds once DB recovers", async () => {
    const state = makeFakeState();
    state.failNextRequests = 3;
    const delays: number[] = [];

    const store = new SupabaseWatcherStore("http://127.0.0.1:54321", SECRET, {
      fetchImpl: createFakePostgrestFetch(state),
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
      maxRetries: 4,
      retryBaseMs: 100,
      logger: createJsonLogger([SECRET]),
    });

    const result = await store.upsertRoom(makeRoom({ id: 15n, status: "lobby" }));
    expect(result).toEqual({ applied: true, status: "lobby" });
    expect(delays).toEqual([100, 200, 400]);
    expect((await store.getRoom(15n))?.id).toBe(15n);
  });

  it("preserves exact u64/bigint digits above MAX_SAFE_INTEGER and rejects values over PG bigint max", async () => {
    const state = makeFakeState();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const store = new SupabaseWatcherStore("http://127.0.0.1:54321", SECRET, {
        fetchImpl: createFakePostgrestFetch(state),
        sleepImpl: noopSleep,
        logger: createJsonLogger([SECRET]),
      });

      const bigRoomId = 9_007_199_254_740_999n;
      const bigNetWorth = PG_BIGINT_MAX;

      const ok = await store.saveRoomWithResults(
        makeRoom({
          id: bigRoomId,
          status: "settled",
          startSlot: 9_007_199_254_741_000n,
          endSlot: 9_007_199_254_747_000n,
        }),
        [
          makeResult({
            roomId: bigRoomId,
            netWorthMilli: bigNetWorth,
            finalCashMilli: bigNetWorth,
            biggestStealValueMilli: 9_007_199_254_740_995n,
          }),
        ],
      );
      expect(ok).toEqual({ applied: true, status: "settled" });

      const loaded = await store.loadRoomsIndex();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]!.id).toBe(bigRoomId);
      expect(loaded[0]!.startSlot).toBe(9_007_199_254_741_000n);
      expect(state.results.get(`${bigRoomId}:Player1111111111111111111111111111111111111`)?.net_worth).toBe(
        PG_BIGINT_MAX.toString(10),
      );

      // Value over PG bigint max (2^63) must be rejected immediately with a clear log
      const overflowId = PG_BIGINT_MAX + 1n;
      await expect(
        store.upsertRoom(makeRoom({ id: overflowId })),
      ).rejects.toThrow(StoreRangeError);

      await expect(
        store.saveRoomWithResults(makeRoom({ id: 20n, status: "ended" }), [
          makeResult({ roomId: 20n, netWorthMilli: PG_BIGINT_MAX + 10n }),
        ]),
      ).rejects.toThrow(StoreRangeError);

      // Confirm rejected room was NOT partially inserted
      expect(await store.getRoom(20n)).toBeNull();
      expect(errSpy).toHaveBeenCalled();
      expect(String(errSpy.mock.calls[0]?.[0] ?? "")).toContain("store_value_out_of_range");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("handles two concurrent watchers racing on the same room without corruption or status regression", async () => {
    const state = makeFakeState();
    const fetchImpl = createFakePostgrestFetch(state);
    const watcherA = new SupabaseWatcherStore("http://127.0.0.1:54321", SECRET, {
      fetchImpl,
      sleepImpl: noopSleep,
      logger: createJsonLogger([SECRET]),
    });
    const watcherB = new SupabaseWatcherStore("http://127.0.0.1:54321", SECRET, {
      fetchImpl,
      sleepImpl: noopSleep,
      logger: createJsonLogger([SECRET]),
    });

    const settledRoom = makeRoom({
      id: 77n,
      status: "settled",
      startedAt: "2026-12-22T02:00:00.000Z",
      endedAt: "2026-12-22T02:05:00.000Z",
      winner: "Player1111111111111111111111111111111111111",
      commitSignatures: ["5SigA111111111111111111111111111111111111111111111111111111111111"],
    });
    const resRow = makeResult({ roomId: 77n });

    // Both watchers simultaneously run overlapping lifecycle writes.
    await Promise.all([
      watcherA.upsertRoom(makeRoom({ id: 77n, status: "lobby" })),
      watcherB.upsertRoom(makeRoom({ id: 77n, status: "running" })),
      watcherA.saveRoomWithResults(settledRoom, [resRow]),
      watcherB.saveRoomWithResults(settledRoom, [resRow]),
      watcherB.upsertRoom(makeRoom({ id: 77n, status: "lobby" })),
    ]);

    const finalRoom = await watcherA.getRoom(77n);
    expect(finalRoom?.status).toBe("settled");
    expect(finalRoom?.winner).toBe("Player1111111111111111111111111111111111111");
    expect(state.results.size).toBe(1);
  });
});
