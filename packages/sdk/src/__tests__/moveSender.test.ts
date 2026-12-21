import { ARENA_CONTRACT, MAX_STEP_PX, crossesWall } from "shared";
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
