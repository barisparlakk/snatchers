import {
  ARENA_CONTRACT,
  MAX_STEP_PX,
  MOVE_WINDOW_MS,
  crossesWall,
  getMaxRollingDistancePx,
  getMaxStepPx,
} from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MoveSender,
  findBasePda,
  findRoomPda,
  rivalBaseAt,
  rivalBaseForMove,
  type MoveSenderOptions,
} from "../index.js";

const bases = ARENA_CONTRACT.bases;

function makeSender(overrides: Partial<MoveSenderOptions> = {}) {
  const sent: { x: number; y: number; at: number; rival: number | null }[] = [];
  const start = { ...ARENA_CONTRACT.belt.startPx };
  const sender = new MoveSender({
    start,
    ownBaseIdx: 0,
    send: async (to, rival) => {
      sent.push({ ...to, at: Date.now(), rival });
      return { signature: "sig", clientSequence: 1n };
    },
    ...overrides,
  });
  return { sender, sent, start: overrides.start ?? start };
}

describe("MoveSender", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000 }));
  afterEach(() => void vi.useRealTimers());

  it("sends 60 Hz positions at 10 Hz and ends on the last one", async () => {
    const { sender, sent, start } = makeSender();
    for (let frame = 1; frame <= 60; frame++) {
      sender.push(start.x + frame * 3.3, start.y);
      await vi.advanceTimersByTimeAsync(1000 / 60);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(sent.length).toBeLessThanOrEqual(12);
    expect(sent.at(-1)!.x).toBe(start.x + 198);
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]!.at - sent[i - 1]!.at).toBeGreaterThanOrEqual(100);
      expect(sent[i]!.x - sent[i - 1]!.x).toBeLessThanOrEqual(MAX_STEP_PX);
    }
  });

  it("splits a late frame's backlog into legal steps instead of one jump", async () => {
    const { sender, sent, start } = makeSender();
    for (let px = 10; px <= 90; px += 10) sender.push(start.x + px, start.y);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent.map((move) => move.x - start.x)).toEqual([10, 40, 70, 90]);
  });

  it("clears the queue and reports it when no step is legal", () => {
    const onBlocked = vi.fn();
    const { sender, sent, start } = makeSender({
      onBlocked,
      getContext: () => ({ stunned: true }),
    });
    sender.push(start.x + 5, start.y);
    expect(sent).toHaveLength(0);
    expect(onBlocked).toHaveBeenCalledWith(start);
  });

  it("names the rival base for every step that ends inside it", async () => {
    const rival = bases[1]!;
    const door = rival.door;
    const x = door.pxRect.x + Math.floor(door.pxRect.w / 2);
    const inward = door.inwardNormal.y;
    const outside = { x, y: door.line.y1 - inward };
    const inside = { x, y: door.line.y1 + 5 * inward };
    expect(crossesWall(outside, inside)).toBe(false);
    expect(rivalBaseAt(inside, 0)).toBe(1);
    expect(rivalBaseAt(inside, 1)).toBeNull();
    expect(rivalBaseAt(outside, 0)).toBeNull();
    expect(
      rivalBaseForMove({ room: 9, to: inside, ownBaseIdx: 0 })?.equals(
        findBasePda(findRoomPda(9)[0], 1)[0],
      ),
    ).toBe(true);

    const { sender, sent } = makeSender({ start: outside });
    sender.push(inside.x, inside.y);
    sender.push(inside.x + 3, inside.y);
    await vi.advanceTimersByTimeAsync(300);
    // The second step still names it, in case the entering step was lost.
    expect(sent.map((move) => move.rival)).toEqual([1, 1]);
  });

  it("repeats the steps after a lost one, within the speed limit", async () => {
    const start = { ...ARENA_CONTRACT.belt.startPx };
    const chain = { ...start };
    const landed: { at: number; px: number }[] = [];
    const onRewind = vi.fn();
    let sends = 0;
    // A chain that loses the second step and refuses jumps and speeding.
    const { sender } = makeSender({
      getContext: () => ({ carrying: true }),
      onRewind,
      send: async (to) => {
        sends += 1;
        const px = Math.hypot(to.x - chain.x, to.y - chain.y);
        const recent = landed.filter((step) => Date.now() - step.at < MOVE_WINDOW_MS);
        const total = recent.reduce((sum, step) => sum + step.px, px);
        if (sends !== 2 && px <= getMaxStepPx(true) && total <= getMaxRollingDistancePx(true)) {
          landed.push({ at: Date.now(), px });
          chain.x = to.x;
          chain.y = to.y;
          setTimeout(() => sender.confirm(to.x, to.y), 60);
        }
        return { signature: "sig", clientSequence: BigInt(sends) };
      },
    });
    sender.confirm(start.x, start.y);
    for (let step = 1; step <= 20; step++) {
      sender.push(start.x + step * 15, start.y);
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onRewind).toHaveBeenCalled();
    expect(chain).toEqual({ x: start.x + 300, y: start.y });

    const total = sends;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sends).toBe(total);
  });

  it("sends a new step at the next interval while it waits for a confirmation", async () => {
    const { sender, sent, start } = makeSender();
    sender.confirm(start.x, start.y);
    sender.push(start.x + 10, start.y);
    // The queue is empty now, so the sender waits to see if this step stalls.
    await vi.advanceTimersByTimeAsync(50);
    sender.push(start.x + 20, start.y);
    await vi.advanceTimersByTimeAsync(100);
    sender.push(start.x + 30, start.y);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent.map((move) => [move.x - start.x, move.at - 1_000])).toEqual([
      [10, 0],
      [20, 100],
      [30, 200],
    ]);
  });

  it("still repeats a lost step when the player keeps walking", async () => {
    const onRewind = vi.fn();
    const { sender, sent, start } = makeSender({ onRewind });
    sender.confirm(start.x, start.y);
    // Nothing is confirmed, while a new position comes in on every frame.
    for (let frame = 1; frame <= 40; frame++) {
      sender.push(start.x + frame, start.y);
      await vi.advanceTimersByTimeAsync(1000 / 60);
    }
    expect(onRewind).toHaveBeenCalledTimes(1);
    expect(onRewind).toHaveBeenCalledWith(start);
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]!.at - sent[i - 1]!.at).toBeGreaterThanOrEqual(100);
    }
  });

  it("continues from the confirmed position after a reset and stops for good", async () => {
    const { sender, sent, start } = makeSender();
    sender.push(start.x + 20, start.y);
    sender.reset(start.x + 100, start.y);
    sender.push(start.x + 120, start.y);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.map((move) => move.x - start.x)).toEqual([20, 120]);
    sender.push(start.x + 130, start.y);
    sender.stop();
    sender.push(start.x + 140, start.y);
    const count = sent.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(count);
  });
});
