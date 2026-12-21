import { describe, expect, it, vi } from "vitest";
import { getPlayTarget, getRoomPlayTarget } from "./playTarget";
import {
  SUPABASE_REVALIDATE_SECONDS,
  fetchLandingDepotData,
  formatPlayerLabel,
  formatMilliCash,
  parseLeaderboardDaily,
  parsePublicRooms,
  type FetchLike,
} from "./supabaseData";

describe("playTarget", () => {
  it("returns the guest lobby path", () => {
    expect(getPlayTarget()).toBe("/play/lobby");
  });

  it("encodes numeric and string room identifiers", () => {
    expect(getRoomPlayTarget(42)).toBe("/play/42");
    expect(getRoomPlayTarget("yard 7")).toBe("/play/yard%207");
  });
});

describe("parsePublicRooms", () => {
  it("parses valid open rooms and filters out ended, settled, or malformed rows", () => {
    const rows = parsePublicRooms([
      {
        id: 14,
        status: "lobby",
        humans: 2,
        bots: 3,
        max_players: 6,
        created_at: "2026-12-21T20:00:00Z",
        started_at: null,
      },
      {
        id: "15",
        status: "running",
        humans: 1,
        bots: 4,
        max_players: 6,
        created_at: "2026-12-21T20:02:00Z",
        started_at: "2026-12-21T20:02:15Z",
      },
      {
        id: 16,
        status: "ended",
        humans: 2,
        bots: 4,
        max_players: 6,
        created_at: "2026-12-21T19:00:00Z",
        started_at: "2026-12-21T19:00:10Z",
      },
      {
        id: -1,
        status: "lobby",
        humans: 1,
        bots: 0,
        max_players: 6,
        created_at: "2026-12-21T20:00:00Z",
      },
      {
        id: 17,
        status: "lobby",
        humans: 1,
        bots: 0,
        max_players: 0,
        created_at: "2026-12-21T20:00:00Z",
      },
      null,
      "bad-row",
    ]);

    expect(rows).toEqual([
      {
        id: 14,
        status: "lobby",
        humans: 2,
        bots: 3,
        maxPlayers: 6,
        createdAt: "2026-12-21T20:00:00Z",
        startedAt: null,
      },
      {
        id: 15,
        status: "running",
        humans: 1,
        bots: 4,
        maxPlayers: 6,
        createdAt: "2026-12-21T20:02:00Z",
        startedAt: "2026-12-21T20:02:15Z",
      },
    ]);
  });

  it("returns an empty array for non-array payloads", () => {
    expect(parsePublicRooms(null)).toEqual([]);
    expect(parsePublicRooms({ message: "error" })).toEqual([]);
  });
});

describe("parseLeaderboardDaily", () => {
  it("parses valid rows, handles null nullable columns, and sorts by rank", () => {
    const rows = parseLeaderboardDaily([
      {
        rank: 2,
        player_pubkey: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        display_name: null,
        rounds_played: 3,
        wins: 1,
        total_net_worth: null,
        total_steals: 4,
        biggest_steal_value: 420,
      },
      {
        rank: "1",
        player_pubkey: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        display_name: "Kora",
        rounds_played: 5,
        wins: 3,
        total_net_worth: 3840,
        total_steals: 9,
        biggest_steal_value: 600,
      },
      {
        rank: 3,
        player_pubkey: "",
        display_name: "MissingKey",
        rounds_played: 1,
        wins: 0,
      },
    ]);

    expect(rows).toEqual([
      {
        rank: 1,
        playerPubkey: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        displayName: "Kora",
        roundsPlayed: 5,
        wins: 3,
        totalNetWorth: 3840,
        totalSteals: 9,
        biggestStealValue: 600,
      },
      {
        rank: 2,
        playerPubkey: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
        displayName: null,
        roundsPlayed: 3,
        wins: 1,
        totalNetWorth: 0,
        totalSteals: 4,
        biggestStealValue: 420,
      },
    ]);
  });

  it("formats display names and shortened pubkeys cleanly", () => {
    expect(
      formatPlayerLabel({
        displayName: "Milo",
        playerPubkey: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      }),
    ).toBe("Milo");

    expect(
      formatPlayerLabel({
        displayName: null,
        playerPubkey: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      }),
    ).toBe("7xKX...gAsU");

    expect(formatMilliCash(1_420_000)).toBe("1,420");
    expect(formatMilliCash(999)).toBe("0");
    expect(formatMilliCash(0)).toBe("0");
  });
});

describe("fetchLandingDepotData", () => {
  it("returns unconfigured without calling fetch when env vars are missing or invalid", async () => {
    const fetchSpy = vi.fn<FetchLike>();

    const missing = await fetchLandingDepotData({
      env: {},
      fetchImpl: fetchSpy,
    });
    expect(missing).toEqual({
      rooms: { state: "unconfigured", items: [] },
      leaderboard: { state: "unconfigured", items: [] },
    });

    const badUrl = await fetchLandingDepotData({
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "not-a-url",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
      },
      fetchImpl: fetchSpy,
    });
    expect(badUrl.rooms.state).toBe("unconfigured");
    expect(badUrl.leaderboard.state).toBe("unconfigured");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("queries both views with anon headers and 30s revalidate when configured", async () => {
    const fetchSpy = vi.fn<FetchLike>(async (input) => {
      const url = String(input);
      if (url.includes("/rest/v1/public_rooms")) {
        return new Response(
          JSON.stringify([
            {
              id: 8,
              status: "lobby",
              humans: 1,
              bots: 3,
              max_players: 6,
              created_at: "2026-12-21T20:10:00Z",
              started_at: null,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify([
          {
            rank: 1,
            player_pubkey: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
            display_name: "Vex",
            rounds_played: 2,
            wins: 2,
            total_net_worth: 2450,
            total_steals: 5,
            biggest_steal_value: 450,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const data = await fetchLandingDepotData({
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co/",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
      },
      fetchImpl: fetchSpy,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const call of fetchSpy.mock.calls) {
      const init = call[1];
      expect(init?.next).toEqual({ revalidate: SUPABASE_REVALIDATE_SECONDS });
      expect(init?.headers).toEqual({
        apikey: "test-anon-key",
        Authorization: "Bearer test-anon-key",
        Accept: "application/json",
      });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }

    expect(data.rooms.state).toBe("ok");
    expect(data.rooms.items).toHaveLength(1);
    expect(data.rooms.items[0]?.id).toBe(8);

    expect(data.leaderboard.state).toBe("ok");
    expect(data.leaderboard.items).toHaveLength(1);
    expect(data.leaderboard.items[0]?.displayName).toBe("Vex");
  });

  it("handles empty arrays honestly without inventing rows", async () => {
    const fetchSpy = vi.fn<FetchLike>(async () => {
      return new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const data = await fetchLandingDepotData({
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
      },
      fetchImpl: fetchSpy,
    });

    expect(data.rooms).toEqual({ state: "ok", items: [] });
    expect(data.leaderboard).toEqual({ state: "ok", items: [] });
  });

  it("returns error states on HTTP failure, invalid JSON, or timeout without throwing", async () => {
    const fetchSpy = vi.fn<FetchLike>(async (input, init) => {
      const url = String(input);
      if (url.includes("public_rooms")) {
        return new Response("Internal Server Error", { status: 500 });
      }
      // Simulate hanging request aborted by timeout
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Timed out", "AbortError"));
        });
      });
    });

    const data = await fetchLandingDepotData({
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
      },
      fetchImpl: fetchSpy,
      timeoutMs: 25,
    });

    expect(data.rooms).toEqual({ state: "error", items: [] });
    expect(data.leaderboard).toEqual({ state: "error", items: [] });
  });

  it("returns error when Supabase responds with a non-array JSON object", async () => {
    const fetchSpy = vi.fn<FetchLike>(async () => {
      return new Response(JSON.stringify({ message: "relation does not exist" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const data = await fetchLandingDepotData({
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
      },
      fetchImpl: fetchSpy,
    });

    expect(data.rooms).toEqual({ state: "error", items: [] });
    expect(data.leaderboard).toEqual({ state: "error", items: [] });
  });
});
