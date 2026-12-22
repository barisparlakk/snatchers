import type { ConnectionManager } from "sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackgroundCalls } from "./backgroundCalls.js";

function makeConnections() {
  const starts: number[] = [];
  const begin = Date.now();
  const call = async () => void starts.push(Date.now() - begin);
  const connections = { withL1Fallback: call, withErFallback: call } as unknown as ConnectionManager;
  return { connections, starts };
}

const noop = async () => undefined;

describe("BackgroundCalls", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("spreads out a burst of calls to both layers", async () => {
    const { connections, starts } = makeConnections();
    const paced = new BackgroundCalls({ spacingMs: 100 }).wrap(connections);
    for (let i = 0; i < 2; i++) {
      void paced.withL1Fallback(noop);
      void paced.withErFallback(noop);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(starts).toEqual([0, 100, 200, 300]);
  });

  it("waits for a payout, but never longer than half a second per call", async () => {
    const { connections, starts } = makeConnections();
    let busy = true;
    const paced = new BackgroundCalls({ spacingMs: 100, isBusy: () => busy }).wrap(connections);
    for (let i = 0; i < 4; i++) void paced.withL1Fallback(noop);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(starts).toEqual([500, 1_100]);
    busy = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(starts).toHaveLength(4);
    expect(starts[3]).toBeLessThan(1_500);
  });

  it("lets everything through at once on shutdown", async () => {
    const { connections, starts } = makeConnections();
    const calls = new BackgroundCalls({ spacingMs: 100, isBusy: () => true });
    const paced = calls.wrap(connections);
    for (let i = 0; i < 50; i++) void paced.withL1Fallback(noop);
    calls.release();
    await vi.advanceTimersByTimeAsync(200);
    expect(starts).toHaveLength(50);
  });
});
