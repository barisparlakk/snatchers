import { describe, expect, it } from "vitest";
import { BASE_PALETTE, DEPOT_COLORS, TAG_SPEC, contrastRatio } from "../render/palette";
import { MIN_TOUCH_TARGET_PX } from "./button";
import {
  buildLobbySlots,
  computeLobbyLayout,
  computeResultsLayout,
  getLobbyStatusText,
} from "./dispatchLayout";
import { prefersReducedMotion } from "./motion";
import { barcodeBars, hashTagId, tagTiltDeg } from "./tag";

describe("shipping tag barcode & tilt determinism", () => {
  it("produces identical barcode bars for the same id and length", () => {
    const a = barcodeBars("room-demo", 24);
    const b = barcodeBars("room-demo", 24);
    expect(a).toEqual(b);
    expect(a).toHaveLength(24);
    for (const width of a) {
      expect([1, 2, 3]).toContain(width);
    }
  });

  it("produces distinct barcode bars for different ids", () => {
    const demo = barcodeBars("demo", 24);
    const alpha = barcodeBars("alpha-7", 24);
    const creature = barcodeBars("creature:0042", 24);
    expect(demo).not.toEqual(alpha);
    expect(demo).not.toEqual(creature);
    expect(alpha).not.toEqual(creature);
  });

  it("handles edge cases cleanly (zero/negative count, empty id)", () => {
    expect(barcodeBars("demo", 0)).toEqual([]);
    expect(barcodeBars("demo", -5)).toEqual([]);
    const emptyIdBars = barcodeBars("", 12);
    expect(emptyIdBars).toHaveLength(12);
    expect(emptyIdBars).toEqual(barcodeBars("", 12));
    expect(hashTagId("")).toBe(hashTagId(""));
  });

  it("keeps deterministic tag tilt within TAG_SPEC.maxTiltDeg", () => {
    for (const id of ["demo", "room-42", "results:demo", "", "tx-5x9a8f1"]) {
      const tilt = tagTiltDeg(id);
      expect(tilt).toBe(tagTiltDeg(id));
      expect(Math.abs(tilt)).toBeLessThanOrEqual(TAG_SPEC.maxTiltDeg);
    }
  });
});

describe("prefersReducedMotion", () => {
  it("reads matchMedia safely and defaults to false without window", () => {
    expect(prefersReducedMotion({})).toBe(false);
    expect(
      prefersReducedMotion({
        matchMedia: (q) => ({ matches: q === "(prefers-reduced-motion: reduce)" }),
      }),
    ).toBe(true);
    expect(
      prefersReducedMotion({
        matchMedia: () => ({ matches: false }),
      }),
    ).toBe(false);
  });
});

describe("Lobby dispatch board state & responsive layout", () => {
  it("shows only honest open state when mock mode is off", () => {
    const slots = buildLobbySlots(false);
    expect(slots).toHaveLength(BASE_PALETTE.length);
    for (const slot of slots) {
      expect(slot.occupantName).toBeNull();
      expect(slot.isLocal).toBe(false);
    }
    expect(getLobbyStatusText(slots)).toBe("Waiting for players");
  });

  it("populates Vex (You), Kora, and Sable when mock mode is enabled", () => {
    const slots = buildLobbySlots(true);
    expect(slots).toHaveLength(BASE_PALETTE.length);

    const occupied = slots.filter((s) => s.occupantName !== null);
    expect(occupied.map((s) => s.occupantName)).toEqual(["Vex", "Kora", "Sable"]);

    const locals = slots.filter((s) => s.isLocal);
    expect(locals).toHaveLength(1);
    expect(locals[0].occupantName).toBe("Vex");
    expect(getLobbyStatusText(slots)).toBe("3 of 6 crews ready");
  });

  it("lays out 3×2 on desktop (1280×800) and 2×3 on mobile (375×667) without overflow", () => {
    const desktop = computeLobbyLayout(1280, 800);
    expect(desktop.columns).toBe(3);
    expect(desktop.rows).toBe(2);
    expect(desktop.compact).toBe(false);
    expect(desktop.slotRects).toHaveLength(6);
    expect(desktop.buttonRect.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

    const mobile = computeLobbyLayout(375, 667);
    expect(mobile.columns).toBe(2);
    expect(mobile.rows).toBe(3);
    expect(mobile.compact).toBe(true);
    expect(mobile.slotRects).toHaveLength(6);
    expect(mobile.buttonRect.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);

    for (const [vw, vh, layout] of [
      [1280, 800, desktop],
      [375, 667, mobile],
      [768, 1024, computeLobbyLayout(768, 1024)],
    ] as const) {
      expect(layout.boardRect.x).toBeGreaterThanOrEqual(0);
      expect(layout.boardRect.x + layout.boardRect.width).toBeLessThanOrEqual(vw);
      expect(layout.boardRect.y).toBeGreaterThanOrEqual(0);
      expect(layout.boardRect.y + layout.boardRect.height).toBeLessThanOrEqual(vh);

      expect(layout.buttonRect.x).toBeGreaterThanOrEqual(0);
      expect(layout.buttonRect.x + layout.buttonRect.width).toBeLessThanOrEqual(vw);
      expect(layout.buttonRect.y + layout.buttonRect.height).toBeLessThanOrEqual(vh);

      for (const rect of layout.slotRects) {
        expect(rect.x).toBeGreaterThanOrEqual(layout.boardRect.x);
        expect(rect.x + rect.width).toBeLessThanOrEqual(
          layout.boardRect.x + layout.boardRect.width,
        );
        expect(rect.y).toBeGreaterThanOrEqual(layout.boardRect.y);
        expect(rect.y + rect.height).toBeLessThanOrEqual(
          layout.boardRect.y + layout.boardRect.height,
        );
      }
    }
  });

  it("fits Results layout within 1280×800 and 375×667 with >= 44px touch targets", () => {
    for (const [vw, vh] of [
      [1280, 800],
      [375, 667],
    ] as const) {
      const layout = computeResultsLayout(vw, vh);
      for (const btn of [layout.primaryButtonRect, layout.secondaryButtonRect]) {
        expect(btn.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(btn.x).toBeGreaterThanOrEqual(0);
        expect(btn.x + btn.width).toBeLessThanOrEqual(vw);
        expect(btn.y).toBeGreaterThanOrEqual(0);
        expect(btn.y + btn.height).toBeLessThanOrEqual(vh);
      }
    }
  });
});

describe("Scene & UI WCAG AA contrast pairs", () => {
  const AA_TEXT = 4.5;

  const textPairs: Array<[string, string, string]> = [
    ["chalk on ink (headings, occupied names)", DEPOT_COLORS.chalkHex, DEPOT_COLORS.inkHex],
    ["chalk on panel (secondary button)", DEPOT_COLORS.chalkHex, DEPOT_COLORS.panelHex],
    ["chalk on asphalt (secondary button hover)", DEPOT_COLORS.chalkHex, DEPOT_COLORS.asphaltHex],
    ["chalkMuted on ink (status, hints)", DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.inkHex],
    ["chalkMuted on asphalt (Open slot text)", DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.asphaltHex],
    ["ink on sodium (primary button & You badge)", DEPOT_COLORS.inkHex, DEPOT_COLORS.sodiumHex],
    ["tagInk on tagPaper (tag caption & value)", DEPOT_COLORS.tagInkHex, DEPOT_COLORS.tagPaperHex],
    ["tagStamp on tagPaper (rubber stamp)", DEPOT_COLORS.tagStampHex, DEPOT_COLORS.tagPaperHex],
  ];

  it.each(textPairs)("%s meets WCAG AA (>= 4.5:1)", (_label, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("every crew rim label meets WCAG AA on both asphalt (open) and ink (occupied) bays", () => {
    for (const crew of BASE_PALETTE) {
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(AA_TEXT);
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.inkHex)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
});
