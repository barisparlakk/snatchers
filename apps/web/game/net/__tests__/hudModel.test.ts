import { testCarried, testCreature, testSnapshot } from "sdk/testing";
import { describe, expect, it } from "vitest";
import { formatCash } from "../../hud/format";
import { netWorthMilli, scoreboard } from "../hudModel";
import { bankValue } from "../roundEvents";

/** The one creature with a broken bank value: 31.5 cash. */
const mopsy = (id: number) => testCreature(id, { species: 2 });

describe("net worth", () => {
  it("adds up exact bank values, like the results on Solana", () => {
    const snapshot = testSnapshot({
      players: { 0: { carrying: testCarried(mopsy(3), "bought") } },
      bases: { 0: { pedestals: [mopsy(1), mopsy(2), null, null, null, null] } },
    });
    expect(netWorthMilli(snapshot, 0)).toBe(120_000 + 3 * 31_500);
    expect(formatCash(scoreboard(snapshot, 0)[0]!.netWorthMilli)).toBe("214");
    // The results page reads the same amount as a bigint.
    expect(formatCash(214_500n)).toBe("214");
  });

  it("shows one creature's value rounded down, like every other amount", () => {
    expect(bankValue(mopsy(1))).toBe(31);
    expect(formatCash(31_500n)).toBe("31");
  });
});
