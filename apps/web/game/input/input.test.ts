import { describe, expect, it } from "vitest";
import { InputState } from "./inputState";
import {
  computeMoveVector,
  isTypingTarget,
  resolveGameAction,
  resolveMoveDirection,
  shouldPreventDefaultKey,
} from "./keymap";
import type { ActionEvent, GameAction, MoveDirection } from "./types";

describe("keymap resolution (GAME_DESIGN §4)", () => {
  it.each<[string, MoveDirection]>([
    ["KeyW", "up"],
    ["ArrowUp", "up"],
    ["KeyS", "down"],
    ["ArrowDown", "down"],
    ["KeyA", "left"],
    ["ArrowLeft", "left"],
    ["KeyD", "right"],
    ["ArrowRight", "right"],
  ])("maps %s to movement direction %s", (code, expected) => {
    expect(resolveMoveDirection(code)).toBe(expected);
  });

  it.each<[string, GameAction]>([
    ["KeyE", "interact"],
    ["Space", "tag"],
    ["KeyQ", "lockDoor"],
    ["Digit1", "buyInsurance"],
  ])("maps %s to action %s", (code, expected) => {
    expect(resolveGameAction(code)).toBe(expected);
  });

  it("falls back to key property when code is omitted", () => {
    expect(resolveMoveDirection(undefined, "W")).toBe("up");
    expect(resolveMoveDirection(undefined, "ArrowLeft")).toBe("left");
    expect(resolveGameAction(undefined, "e")).toBe("interact");
    expect(resolveGameAction(undefined, " ")).toBe("tag");
    expect(resolveGameAction(undefined, "q")).toBe("lockDoor");
    expect(resolveGameAction(undefined, "1")).toBe("buyInsurance");
  });

  it("normalizes diagonal vectors to unit length and cancels opposite keys", () => {
    const diag = computeMoveVector(new Set<MoveDirection>(["up", "right"]));
    expect(diag.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(diag.y).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(1, 6);

    expect(computeMoveVector(new Set<MoveDirection>(["left", "right"]))).toEqual({
      x: 0,
      y: 0,
    });
    expect(computeMoveVector(new Set<MoveDirection>(["up", "down", "left"]))).toEqual({
      x: -1,
      y: 0,
    });
  });

  it("prevents default on arrow keys and space only", () => {
    expect(shouldPreventDefaultKey("ArrowUp")).toBe(true);
    expect(shouldPreventDefaultKey("Space")).toBe(true);
    expect(shouldPreventDefaultKey("KeyW")).toBe(false);
    expect(shouldPreventDefaultKey("KeyE")).toBe(false);
  });

  it("detects editable typing targets safely", () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({ tagName: "CANVAS" } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(
      isTypingTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget),
    ).toBe(true);
  });
});

describe("InputState movement & action events", () => {
  it("tracks simultaneous WASD + Arrow keys without dropping direction on single release", () => {
    const input = new InputState();

    input.handleKeyDown({ code: "KeyW" });
    input.handleKeyDown({ code: "ArrowUp" });
    expect(input.isDirectionHeld("up")).toBe(true);
    expect(input.getMoveVector()).toEqual({ x: 0, y: -1 });

    // Releasing W while ArrowUp is still held keeps moving up
    input.handleKeyUp({ code: "KeyW" });
    expect(input.isDirectionHeld("up")).toBe(true);
    expect(input.getMoveVector()).toEqual({ x: 0, y: -1 });

    input.handleKeyUp({ code: "ArrowUp" });
    expect(input.isDirectionHeld("up")).toBe(false);
    expect(input.getMoveVector()).toEqual({ x: 0, y: 0 });
  });

  it("normalizes diagonal movement and clears all held keys on clear()", () => {
    const input = new InputState();
    input.handleKeyDown({ code: "KeyS" });
    input.handleKeyDown({ code: "KeyD" });

    const vec = input.getMoveVector();
    expect(vec.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(vec.y).toBeCloseTo(Math.SQRT1_2, 6);

    input.clear();
    expect(input.getMoveVector()).toEqual({ x: 0, y: 0 });
  });

  it("emits edge-triggered action events for E, Space, Q, and 1 while ignoring key repeat", () => {
    const input = new InputState();
    const events: ActionEvent[] = [];
    const tags: ActionEvent[] = [];

    const unsubAll = input.onAction((e) => events.push(e));
    const unsubTag = input.onSpecificAction("tag", (e) => tags.push(e));

    input.handleKeyDown({ code: "KeyE", timestamp: 10 });
    input.handleKeyDown({ code: "KeyE", repeat: true, timestamp: 20 });
    input.handleKeyDown({ code: "Space", timestamp: 30 });
    input.handleKeyDown({ code: "KeyQ", timestamp: 40 });
    input.handleKeyDown({ code: "Digit1", timestamp: 50 });

    expect(events).toEqual([
      { action: "interact", timestamp: 10 },
      { action: "tag", timestamp: 30 },
      { action: "lockDoor", timestamp: 40 },
      { action: "buyInsurance", timestamp: 50 },
    ]);
    expect(tags).toEqual([{ action: "tag", timestamp: 30 }]);

    unsubAll();
    unsubTag();
    input.handleKeyDown({ code: "Space", timestamp: 60 });
    expect(events).toHaveLength(4);
    expect(tags).toHaveLength(1);
  });

  it("supports analog movement with partial tilt, clamping to 1, and keyboard fallback", () => {
    const input = new InputState();

    // Partial tilt preserves magnitude < 1
    input.setAnalogMove({ x: 0.3, y: -0.4 });
    const partial = input.getMoveVector();
    expect(partial.x).toBeCloseTo(0.3, 6);
    expect(partial.y).toBeCloseTo(-0.4, 6);
    expect(Math.hypot(partial.x, partial.y)).toBeCloseTo(0.5, 6);

    // Magnitude > 1 is clamped to unit length while preserving direction
    input.setAnalogMove({ x: 3, y: 4 });
    const clamped = input.getMoveVector();
    expect(clamped.x).toBeCloseTo(0.6, 6);
    expect(clamped.y).toBeCloseTo(0.8, 6);
    expect(Math.hypot(clamped.x, clamped.y)).toBeCloseTo(1, 6);

    // Analog takes precedence over held keyboard keys while non-zero
    input.handleKeyDown({ code: "KeyA" });
    expect(input.getMoveVector().x).toBeCloseTo(0.6, 6);

    // Zero or null analog falls back to held keyboard movement
    input.setAnalogMove({ x: 0, y: 0 });
    expect(input.getMoveVector()).toEqual({ x: -1, y: 0 });

    input.setAnalogMove({ x: 0.25, y: 0 });
    expect(input.getMoveVector()).toEqual({ x: 0.25, y: 0 });

    input.setAnalogMove(null);
    expect(input.getMoveVector()).toEqual({ x: -1, y: 0 });

    // Non-finite inputs clear analog safely
    input.setAnalogMove({ x: Number.NaN, y: 0.5 });
    expect(input.getMoveVector()).toEqual({ x: -1, y: 0 });

    // clear() clears both keyboard and analog state
    input.setAnalogMove({ x: 0.5, y: 0.5 });
    input.clear();
    expect(input.getMoveVector()).toEqual({ x: 0, y: 0 });
  });

  it("dispatches triggerAction to the same listeners as keyboard presses", () => {
    const input = new InputState();
    const allEvents: ActionEvent[] = [];
    const interactEvents: ActionEvent[] = [];

    input.onAction((event) => allEvents.push(event));
    input.onSpecificAction("interact", (event) => interactEvents.push(event));

    input.triggerAction("interact", 100);
    input.triggerAction("tag", 200);
    input.triggerAction("lockDoor", 300);
    input.triggerAction("buyInsurance", 400);

    expect(allEvents).toEqual([
      { action: "interact", timestamp: 100 },
      { action: "tag", timestamp: 200 },
      { action: "lockDoor", timestamp: 300 },
      { action: "buyInsurance", timestamp: 400 },
    ]);
    expect(interactEvents).toEqual([{ action: "interact", timestamp: 100 }]);
  });
});
