import type { RoundResults } from "./resultsData";
import { parsePlayers } from "./resultsData";

/** Fixture for `?mock=1`. Import it only behind that check. */
export function createSampleResults(roomId: string): RoundResults {
  const row = (
    seat: number,
    display_name: string | null,
    is_bot: boolean,
    net_worth: number,
    steals: number,
    stolen_from: number,
    biggest_steal_value: number,
    mvp_creature: unknown = null,
  ) => ({
    player_pubkey: `Samp1eP1ayer${seat}`.padEnd(43, "x"),
    display_name,
    base_idx: seat,
    is_bot,
    rank: null,
    net_worth,
    steals,
    stolen_from,
    biggest_steal_value,
    mvp_creature,
  });

  const players = parsePlayers([
    row(0, "Alpha", false, 4_812_400, 4, 1, 1_680_000, {
      species: 11,
      rarity: 2,
      mutation: 1,
      bank_value: 1_680_000,
    }),
    row(3, "Bot-1", true, 3_975_000, 2, 3, 728_000, {
      species: 8,
      rarity: 2,
      mutation: 0,
      bank_value: 728_000,
    }),
    row(1, null, false, 2_640_900, 1, 2, 546_000),
    row(5, "Bot-2", true, 1_902_000, 1, 1, 210_000),
    row(4, "Bot-3", true, 1_155_300, 0, 1, 0),
    row(2, "Bot-4", true, 640_000, 0, 0, 0),
  ]);

  return {
    state: "ok",
    room: { id: roomId, status: "ended", endedAt: null, commitSignatures: [] },
    players: players ?? [],
  };
}
