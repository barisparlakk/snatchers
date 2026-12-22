import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playCrew } from "../crew.js";
import { FakeChain } from "./fakeChain.js";

describe("a crew on a rollup with the delays of devnet", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("aims at where creatures and thieves will be", async () => {
    const seats = [0, 2, 3, 5];
    const chain = new FakeChain({ seats, seed: 21 });
    const feed = await chain.openFeed();
    const onError = vi.fn();
    const crew = seats.map((seat) => ({ seat, keypair: chain.keypair(seat) }));
    const stop = playCrew(feed, crew, { onError });
    await vi.advanceTimersByTimeAsync(240_000);
    stop();
    chain.stop();
    await feed.close();

    const results = (name: string) => {
      const { ok = 0, ...failures } = chain.actions[name] ?? {};
      const tried = Object.values(failures).reduce((sum, count) => sum + count, ok);
      return { ok, missed: (failures.NotInRange ?? 0) / tried };
    };
    // Without aiming ahead, nine of ten purchases and tags were out of range.
    expect(results("buy").ok).toBeGreaterThan(12);
    expect(results("buy").missed).toBeLessThan(0.25);
    expect(results("tag").ok).toBeGreaterThan(2);
    expect(results("tag").missed).toBeLessThan(0.6);
    expect(results("place").missed).toBeLessThan(0.1);
    expect(results("grab").missed).toBeLessThan(0.1);
    expect(onError).not.toHaveBeenCalled();
  }, 60_000);
});
