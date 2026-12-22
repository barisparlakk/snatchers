import { afterEach, describe, expect, it, vi } from "vitest";
import { computeEdgeArrow, resolveArrowInsets } from "./arrowMath";
import { ConfettiBurst, MAX_CONFETTI_PIECES } from "./confetti";
import { createFxBus, type GameFxEvent } from "./events";
import { isValidExplorerUrl } from "./FxOverlay";
import { DEFAULT_HIT_STOP_MS, HitStopController } from "./hitStop";

describe("FxBus", () => {
  it("subscribes, emits typed events, and unsubscribes via returned function or method", () => {
    const bus = createFxBus();
    const received: GameFxEvent[] = [];
    const listenerA = (event: GameFxEvent) => received.push(event);
    const listenerB = vi.fn();

    const unsubA = bus.subscribe(listenerA);
    bus.subscribe(listenerB);
    expect(bus.listenerCount).toBe(2);

    bus.emit({ type: "buy" });
    expect(received).toEqual([{ type: "buy" }]);
    expect(listenerB).toHaveBeenCalledTimes(1);

    unsubA();
    expect(bus.listenerCount).toBe(1);

    bus.emit({ type: "place" });
    expect(received).toHaveLength(1);
    expect(listenerB).toHaveBeenCalledTimes(2);

    bus.unsubscribe(listenerB);
    expect(bus.listenerCount).toBe(0);
  });

  it("handles unsubscribe inside a listener without skipping sibling listeners", () => {
    const bus = createFxBus();
    const calls: string[] = [];

    const first = () => {
      calls.push("first");
      bus.unsubscribe(first);
    };
    const second = () => {
      calls.push("second");
    };

    bus.subscribe(first);
    bus.subscribe(second);

    bus.emit({ type: "uiClick" });
    expect(calls).toEqual(["first", "second"]);

    bus.emit({ type: "uiClick" });
    expect(calls).toEqual(["first", "second", "second"]);

    bus.clear();
    expect(bus.listenerCount).toBe(0);
  });
});

describe("HitStopController", () => {
  it("freezes render delta for 80 ms and cleanly spills over the remainder", () => {
    const hitStop = new HitStopController(false);
    expect(hitStop.isActive()).toBe(false);
    expect(hitStop.getTimeScale()).toBe(1);

    hitStop.trigger();
    expect(hitStop.isActive()).toBe(true);
    expect(hitStop.getRemainingMs()).toBe(DEFAULT_HIT_STOP_MS);
    expect(hitStop.getTimeScale()).toBe(0);

    const step1 = hitStop.step(50);
    expect(step1.renderDeltaMs).toBe(0);
    expect(step1.timeScale).toBe(0);
    expect(step1.active).toBe(true);
    expect(step1.remainingMs).toBe(30);

    // 40 ms straddles the remaining 30 ms -> 10 ms passes to rendering
    const step2 = hitStop.step(40);
    expect(step2.renderDeltaMs).toBe(10);
    expect(step2.timeScale).toBeCloseTo(0.25, 5);
    expect(step2.active).toBe(false);
    expect(step2.remainingMs).toBe(0);

    // Subsequent frames run at normal 1.0 time scale
    const step3 = hitStop.step(16);
    expect(step3.renderDeltaMs).toBe(16);
    expect(step3.timeScale).toBe(1);
    expect(step3.active).toBe(false);
  });

  it("is a no-op when reduced motion is enabled", () => {
    const hitStop = new HitStopController(true);
    hitStop.trigger(80);
    expect(hitStop.isActive()).toBe(false);

    const step = hitStop.step(16);
    expect(step.renderDeltaMs).toBe(16);
    expect(step.timeScale).toBe(1);

    // Enabling reduced motion mid-freeze clears it immediately
    const live = new HitStopController(false);
    live.trigger(80);
    expect(live.isActive()).toBe(true);
    live.setReducedMotion(true);
    expect(live.isActive()).toBe(false);
    expect(live.step(16).renderDeltaMs).toBe(16);
  });
});

describe("computeEdgeArrow", () => {
  const viewport = { width: 1000, height: 600 };

  it("places an on-screen target inside safe bounds pointing down at the thief", () => {
    const res = computeEdgeArrow({ x: 500, y: 300, onScreen: true }, viewport, 40);
    expect(res.offScreen).toBe(false);
    expect(res.edge).toBe("inside");
    expect(res.x).toBe(500);
    expect(res.y).toBe(254);
    expect(res.angleDeg).toBe(90);
  });

  it("clamps off-screen targets to right, left, top, and bottom edges with correct angles", () => {
    const right = computeEdgeArrow({ x: 1600, y: 300, onScreen: false }, viewport, 40);
    expect(right.offScreen).toBe(true);
    expect(right.edge).toBe("right");
    expect(right.x).toBe(960);
    expect(right.y).toBe(300);
    expect(right.angleDeg).toBe(0);

    const left = computeEdgeArrow({ x: -400, y: 300, onScreen: false }, viewport, 40);
    expect(left.edge).toBe("left");
    expect(left.x).toBe(40);
    expect(left.y).toBe(300);
    expect(Math.abs(left.angleDeg)).toBe(180);

    const top = computeEdgeArrow({ x: 500, y: -300, onScreen: false }, viewport, 40);
    expect(top.edge).toBe("top");
    expect(top.x).toBe(500);
    expect(top.y).toBe(40);
    expect(top.angleDeg).toBe(-90);

    const bottom = computeEdgeArrow({ x: 500, y: 1200, onScreen: false }, viewport, 40);
    expect(bottom.edge).toBe("bottom");
    expect(bottom.x).toBe(500);
    expect(bottom.y).toBe(560);
    expect(bottom.angleDeg).toBe(90);
  });

  it("clamps to edge when onScreen is false even if coordinates fall inside viewport, and handles center safely", () => {
    const behindCenter = computeEdgeArrow({ x: 500, y: 300, onScreen: false }, viewport, 40);
    expect(behindCenter.offScreen).toBe(true);
    expect(Number.isFinite(behindCenter.x)).toBe(true);
    expect(Number.isFinite(behindCenter.y)).toBe(true);
    expect(behindCenter.edge).toBe("top");
  });

  it("respects a different inset on every side", () => {
    const insets = { top: 150, right: 60, bottom: 90, left: 20 };
    const at = (x: number, y: number) =>
      computeEdgeArrow({ x, y, onScreen: false }, viewport, insets);
    expect(at(500, -900).y).toBe(150);
    expect(at(500, 1500).y).toBe(510);
    expect(at(-900, 300).x).toBe(20);
    expect(at(1900, 300).x).toBe(940);
  });

  it("keeps a usable box on a small phone screen", () => {
    const phone = { width: 375, height: 260 };
    const insets = resolveArrowInsets(phone);
    expect(insets.top + insets.bottom).toBeLessThan(phone.height / 2);
    const arrow = computeEdgeArrow({ x: 4000, y: -20, onScreen: false }, phone, insets);
    expect(arrow.x).toBe(phone.width - insets.right);
    expect(arrow.y).toBeGreaterThanOrEqual(insets.top);
  });
});

describe("the marker for a thief above the screen", () => {
  it.each([
    { width: 375, height: 667, alertBottom: 242 },
    { width: 390, height: 844, alertBottom: 278 },
    { width: 667, height: 375, alertBottom: 114 },
    { width: 844, height: 390, alertBottom: 114 },
  ])("stays under the robbery alert at $width x $height", ({ width, height, alertBottom }) => {
    const viewport = { width, height };
    const above = { x: width / 2, y: -400, onScreen: false };
    const arrow = computeEdgeArrow(above, viewport, resolveArrowInsets(viewport));
    // The marker is 40px tall and centered on its point.
    expect(arrow.y - 20).toBeGreaterThanOrEqual(alertBottom);
    expect(arrow.y).toBeLessThan(height / 2);
  });
});

describe("isValidExplorerUrl", () => {
  it("allows only full https URLs", () => {
    expect(
      isValidExplorerUrl("https://explorer.solana.com/tx/abc123?cluster=devnet"),
    ).toBe(true);
    expect(isValidExplorerUrl("http://explorer.solana.com/tx/abc123")).toBe(false);
    expect(isValidExplorerUrl(undefined)).toBe(false);
    expect(isValidExplorerUrl("")).toBe(false);
    expect(isValidExplorerUrl("   ")).toBe(false);
    expect(isValidExplorerUrl("javascript:alert(1)")).toBe(false);
    expect(isValidExplorerUrl("not-a-url")).toBe(false);
  });
});

describe("ConfettiBurst", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("caps its pieces, stops its frame loop when they land, and clears on demand", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("window", {
      devicePixelRatio: 1,
      requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
      cancelAnimationFrame: vi.fn(),
    });
    const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
    const canvas = {
      clientWidth: 800,
      clientHeight: 500,
      width: 0,
      height: 0,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;

    const confetti = new ConfettiBurst(canvas, () => 0.5);
    for (let i = 0; i < 6; i += 1) confetti.burst();
    expect(confetti.getPieceCount()).toBe(MAX_CONFETTI_PIECES);
    expect(frames).toHaveLength(1);

    let nowMs = performance.now();
    while (frames.length > 0) {
      nowMs += 50;
      frames.shift()?.(nowMs);
    }
    expect(confetti.getPieceCount()).toBe(0);

    confetti.burst();
    confetti.clear();
    expect(confetti.getPieceCount()).toBe(0);
  });
});
