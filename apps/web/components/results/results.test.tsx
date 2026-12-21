import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../landing/supabaseData";
import { canChoose, getCreatureActions } from "./creatureActions";
import {
  fetchRoundResults,
  formatMilliCash,
  getHighlights,
  parseMvpCreature,
  parsePlayers,
  parseRoomId,
  type RoundResults,
} from "./resultsData";
import { ResultsView } from "./ResultsView";

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co/",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
};
const ROOM = {
  id: "2",
  status: "settled",
  ended_at: "2026-12-21T20:05:00Z",
  commit_signatures: [],
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    player_pubkey: "HumanBeta2222222222222222222222222222222222",
    display_name: "Beta",
    base_idx: 0,
    is_bot: false,
    rank: 1,
    net_worth: "1850000",
    steals: 4,
    stolen_from: 0,
    biggest_steal_value: "600000",
    mvp_creature: { species: 10, rarity: 3, mutation: 2, bank_value: 600000 },
    ...overrides,
  };
}

function fakeFetch(rooms: unknown, rows: unknown, status = 200) {
  return vi.fn<FetchLike>(async (input) =>
    Response.json(String(input).includes("/public_rooms?") ? rooms : rows, { status }),
  );
}

describe("parseRoomId", () => {
  it("accepts canonical numbers that fit the column", () => {
    expect(parseRoomId("0")).toBe("0");
    expect(parseRoomId("9223372036854775807")).toBe("9223372036854775807");
    for (const bad of ["", "01", "-1", "1.5", "lobby", "9223372036854775808", "1&select=*", "1 "]) {
      expect(parseRoomId(bad)).toBeNull();
    }
  });
});

describe("parsePlayers", () => {
  it("sorts by net worth and uses the rank only for ties", () => {
    const players = parsePlayers([
      row({ player_pubkey: "low", net_worth: "10", rank: 1 }),
      row({ player_pubkey: "tied-second", net_worth: "9007199254740993", rank: 3 }),
      row({ player_pubkey: "tied-first", net_worth: "9007199254740993", rank: 2 }),
      row({ player_pubkey: "just-below", net_worth: "9007199254740992", rank: null }),
    ]);
    expect(players?.map((player) => player.playerPubkey)).toEqual([
      "tied-first",
      "tied-second",
      "just-below",
      "low",
    ]);
  });

  it("accepts safe JSON numbers and empty optional columns", () => {
    const [player] = parsePlayers([
      row({ net_worth: 5, display_name: " ", base_idx: null, rank: null, mvp_creature: null }),
    ])!;
    expect(player).toMatchObject({
      netWorthMilli: 5n,
      displayName: null,
      baseIdx: null,
      rank: null,
      mvpCreature: null,
    });
  });

  it("rejects the whole ranking when one row is unreadable", () => {
    for (const bad of [
      row({ player_pubkey: "" }),
      row({ net_worth: null }),
      row({ net_worth: -1 }),
      row({ net_worth: 2 ** 53 }),
      row({ is_bot: "no" }),
      row({ steals: "4" }),
      null,
    ]) {
      expect(parsePlayers([row(), bad])).toBeNull();
    }
    expect(parsePlayers({ message: "error" })).toBeNull();
  });
});

describe("parseMvpCreature", () => {
  it("needs known ids and a value", () => {
    expect(parseMvpCreature(row().mvp_creature)?.species.name).toBe("Sprinkle Shark");
    expect(parseMvpCreature({ species: 12, rarity: 0, mutation: 0, bank_value: 1 })).toBeNull();
    expect(
      parseMvpCreature({ species: "toString", rarity: 0, mutation: 0, bank_value: 1 }),
    ).toBeNull();
    expect(parseMvpCreature({ species: 1, rarity: 0, mutation: 0 })).toBeNull();
  });
});

describe("getHighlights", () => {
  it("names everyone who shares a highlight and nobody when nothing happened", () => {
    const shared = getHighlights(
      parsePlayers([
        row({ player_pubkey: "a", stolen_from: 2 }),
        row({ player_pubkey: "b", stolen_from: 2, mvp_creature: null }),
      ])!,
    );
    expect(shared.biggestSteal.by).toHaveLength(2);
    expect(shared.mostStolenFrom).toMatchObject({ count: 2 });
    expect(shared.mvp?.player.playerPubkey).toBe("a");

    const quiet = getHighlights(
      parsePlayers([row({ biggest_steal_value: "0", stolen_from: 0, mvp_creature: null })])!,
    );
    expect(quiet.biggestSteal.by).toEqual([]);
    expect(quiet.mostStolenFrom.players).toEqual([]);
    expect(quiet.mvp).toBeNull();
  });
});

describe("fetchRoundResults", () => {
  it("reads both public views with the anon key", async () => {
    const fetchImpl = fakeFetch([ROOM], [row()]);
    const results = await fetchRoundResults("2", { env: ENV, fetchImpl });
    expect(results.state).toBe("ok");
    const urls = fetchImpl.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toMatch(
      /^https:\/\/project\.supabase\.co\/rest\/v1\/public_rooms\?.*id=eq\.2$/,
    );
    expect(urls[1]).toMatch(/\/public_room_results\?.*net_worth::text.*room_id=eq\.2$/);
    expect(fetchImpl.mock.calls[0]![1]?.headers).toMatchObject({ apikey: "anon" });
  });

  it("keeps unconfigured, missing, unfinished and failed apart", async () => {
    const load = (rooms: unknown, rows: unknown, status?: number) =>
      fetchRoundResults("2", { env: ENV, fetchImpl: fakeFetch(rooms, rows, status) });
    const unused = fakeFetch([], []);
    expect((await fetchRoundResults("2", { env: {}, fetchImpl: unused })).state).toBe(
      "unconfigured",
    );
    expect(unused).not.toHaveBeenCalled();
    expect((await load([], [])).state).toBe("not-found");
    expect((await load([{ ...ROOM, status: "running" }], [row()])).state).toBe("pending");
    expect((await load([ROOM], [])).state).toBe("pending");
    expect((await load([ROOM], [row(), {}])).state).toBe("error");
    expect((await load([ROOM], [row()], 500)).state).toBe("error");
    expect((await load({ message: "x" }, [])).state).toBe("error");
  });
});

describe("formatMilliCash", () => {
  it("shows whole cash", () => {
    expect(formatMilliCash(1_420_999n)).toBe("1,420");
    expect(formatMilliCash(999n)).toBe("0");
  });
});

describe("ResultsView", () => {
  const render = (results: RoundResults | null, roomId: string | null = "2") =>
    renderToStaticMarkup(
      <ResultsView
        roomId={roomId}
        results={results}
        explorer={{ cluster: "devnet", rpcUrl: "https://api.devnet.solana.com" }}
        sample={false}
      />,
    );
  const room = { id: "2", status: "settled", endedAt: null, commitSignatures: [] } as const;

  it("labels bots, links valid commit signatures and offers no cash-out", () => {
    const signature = "4".repeat(88);
    const html = render({
      state: "ok",
      room: { ...room, commitSignatures: [signature, "not a signature"] },
      players: parsePlayers([
        row(),
        row({ player_pubkey: "bot", display_name: "Rusty", is_bot: true, net_worth: "1" }),
      ])!,
    });
    expect(html).toContain("Beta wins room 2");
    expect(html).toMatch(/Rusty<\/span><span[^>]*>Bot</);
    expect(html).toContain(`/tx/${signature}?cluster=devnet`);
    expect(html).not.toContain("not a signature");
    expect(html).not.toMatch(/cash out|sell to bank|sample data/i);
  });

  it("has its own words for every state", () => {
    const pages = [
      render(null, null),
      render({ state: "unconfigured" }),
      render({ state: "error" }),
      render({ state: "not-found" }),
      render({ state: "pending", room: { ...room, status: "lobby" } }),
      render({ state: "pending", room: { ...room, status: "running" } }),
      render({ state: "pending", room }),
    ].map((html) => /<h2[^>]*>(.*?)<\/h2>/.exec(html)?.[1]);
    expect(new Set(pages).size).toBe(7);
    expect(pages).not.toContain(undefined);
  });
});

describe("creature actions", () => {
  it("stay hidden until an action is supported", () => {
    expect(canChoose(getCreatureActions())).toBe(false);
    const run = async () => undefined;
    const creatures = [{ id: "1", label: "Pebblehog" }];
    expect(canChoose({ supported: [], creatures, run })).toBe(false);
    expect(canChoose({ supported: ["cash-out"], creatures, run })).toBe(true);
  });
});
