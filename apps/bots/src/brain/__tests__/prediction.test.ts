import { ARENA_CONTRACT, ER_SLOT_TIME_MS, ROUND_DURATION_MS, msToSlots } from "shared";
import { describe, expect, it } from "vitest";
import { createMovePredictor, type PointPx, type WorldView } from "../index.js";

function makeMinimalView(slot: number, pos: PointPx): WorldView {
  const roundStartSlot = 100;
  const roundEndSlot = roundStartSlot + msToSlots(ROUND_DURATION_MS, ER_SLOT_TIME_MS);
  return {
    slot,
    msPerSlot: ER_SLOT_TIME_MS,
    roundStartSlot,
    roundEndSlot,
    me: {
      seat: 0,
      position: pos,
      carrying: null,
      cash: 120,
      stunnedUntilSlot: 0,
      recentMoves: [],
    },
    players: [
      { seat: 0, position: pos, carrying: null, isBot: true, active: true },
    ],
    bases: [
      {
        seat: 0,
        pedestals: [null, null, null, null, null, null],
        reservedPedestals: 0,
        lockUntilSlot: 0,
        lockReadySlot: 0,
        insuredUntilSlot: [0, 0, 0, 0, 0, 0],
        active: true,
      },
    ],
    belt: [],
  };
}

describe("MovePredictor (Section A)", () => {
  it("A1: clears pending queue on TooFast when moves are pending, and on lost-move timeout", () => {
    const pred = createMovePredictor();
    const p0: PointPx = { x: 500, y: 500 };
    const p1: PointPx = { x: 520, y: 500 };
    const p2: PointPx = { x: 540, y: 500 };

    // Establish baseline RTT = 1 (delay 0)
    const v1 = makeMinimalView(100, p0);
    expect(pred.reconcile(v1, 1)).toEqual({ status: "ready", position: p0 });
    pred.recordMove(p0, p1, v1, 1);

    const v2 = makeMinimalView(102, p1);
    expect(pred.reconcile(v2, 2)).toEqual({ status: "ready", position: p1 });
    expect(pred.getPendingCount()).toBe(0);

    // Send two moves; first is silently lost -> second triggers TooFast while queue non-empty
    pred.recordMove(p1, p2, v2, 2);
    pred.recordMove(p2, { x: 560, y: 500 }, v2, 3);
    expect(pred.getPendingCount()).toBe(2);

    pred.onMoveRejected({ x: 560, y: 500 }, "TooFast", v2, 3);
    expect(pred.getPendingCount()).toBe(0);
    expect(pred.reconcile(makeMinimalView(106, p1), 4)).toEqual({
      status: "ready",
      position: p1,
    });

    // Lost-move timeout without any rejection: at delay 0 (RTT=1), view sitting at oldest.from on next tick clears immediately
    const v5 = makeMinimalView(108, p1);
    pred.recordMove(p1, p2, v5, 5);
    const timedOut = pred.reconcile(makeMinimalView(110, p1), 6);
    expect(timedOut).toEqual({ status: "ready", position: p1 });
    expect(pred.getPendingCount()).toBe(0);
  });

  it("A2: ignores out-of-order views without mutating state and signals divergence idle", () => {
    const pred = createMovePredictor();
    const p0: PointPx = { x: 500, y: 500 };
    const p1: PointPx = { x: 520, y: 500 };

    const v1 = makeMinimalView(200, p0);
    expect(pred.reconcile(v1, 1)).toEqual({ status: "ready", position: p0 });
    pred.recordMove(p0, p1, v1, 1);

    // Out-of-order view (slot 196 < 200) -> stale, pending queue untouched, lastViewSlot untouched
    const stale = pred.reconcile(makeMinimalView(196, { x: 400, y: 400 }), 2);
    expect(stale).toEqual({ status: "stale" });
    expect(pred.getPendingCount()).toBe(1);
    expect(pred.getLastViewSlot()).toBe(200);

    // Real divergence: view jumps to unexpected position (matches neither p0 nor p1)
    const unexpected: PointPx = { x: 600, y: 600 };
    const div = pred.reconcile(makeMinimalView(204, unexpected), 3);
    expect(div).toEqual({ status: "diverged", position: unexpected });
    expect(pred.getPendingCount()).toBe(0);
  });

  it("A3: adapts measured delay & queue limits dynamically and idles when queue is full without resetting", () => {
    const pred = createMovePredictor();
    const start = ARENA_CONTRACT.bases[0]!.spawn;

    // Fill queue before first echo (default RTT=3 -> maxPending=5)
    let cur = start;
    const baseView = makeMinimalView(100, start);
    expect(pred.reconcile(baseView, 1)).toEqual({ status: "ready", position: start });

    for (let t = 1; t <= 5; t += 1) {
      const next = { x: cur.x, y: cur.y + 20 };
      pred.recordMove(cur, next, baseView, t);
      cur = next;
    }
    expect(pred.getPendingCount()).toBe(5);

    // At tick 6, view is still at start: queue is full -> must return queue_full at predicted pos (NOT reset!)
    const fullRes = pred.reconcile(makeMinimalView(102, start), 6);
    expect(fullRes).toEqual({ status: "queue_full", position: cur });
    expect(pred.getPendingCount()).toBe(5);

    // Echo of first move arrives at tick 10 (delay 8 -> RTT = 9)
    const firstEnd = { x: start.x, y: start.y + 20 };
    const afterEcho = pred.reconcile(makeMinimalView(104, firstEnd), 10);
    expect(afterEcho.status).toBe("ready");
    expect(pred.getMeasuredRttTicks()).toBeGreaterThanOrEqual(8);
    expect(pred.getMaxPendingMoves()).toBeGreaterThanOrEqual(10);
    expect(pred.getActionDebounceTicks()).toBeGreaterThanOrEqual(10);

    // Clamped at most 20 ticks even under extreme RTT
    const hugeView = makeMinimalView(106, { x: start.x, y: start.y + 40 });
    pred.reconcile(hugeView, 50);
    expect(pred.getMeasuredRttTicks()).toBeLessThanOrEqual(20);
    expect(pred.getMeasuredDelayTicks()).toBeLessThanOrEqual(20);
  });
});
