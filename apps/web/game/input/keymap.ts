import type { GameAction, MoveDirection, MoveVector } from "./types";

const CODE_TO_MOVE: Readonly<Record<string, MoveDirection>> = {
  KeyW: "up",
  ArrowUp: "up",
  KeyS: "down",
  ArrowDown: "down",
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
};

const KEY_TO_MOVE: Readonly<Record<string, MoveDirection>> = {
  w: "up",
  arrowup: "up",
  s: "down",
  arrowdown: "down",
  a: "left",
  arrowleft: "left",
  d: "right",
  arrowright: "right",
};

const CODE_TO_ACTION: Readonly<Record<string, GameAction>> = {
  KeyE: "interact",
  Space: "tag",
  KeyQ: "lockDoor",
  Digit1: "buyInsurance",
};

const KEY_TO_ACTION: Readonly<Record<string, GameAction>> = {
  e: "interact",
  " ": "tag",
  spacebar: "tag",
  q: "lockDoor",
  "1": "buyInsurance",
};

const PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
]);

export function resolveMoveDirection(
  code?: string,
  key?: string,
): MoveDirection | null {
  if (code && code in CODE_TO_MOVE) {
    return CODE_TO_MOVE[code];
  }
  if (key) {
    const normalized = key.toLowerCase();
    if (normalized in KEY_TO_MOVE) {
      return KEY_TO_MOVE[normalized];
    }
  }
  return null;
}

export function resolveGameAction(
  code?: string,
  key?: string,
): GameAction | null {
  if (code && code in CODE_TO_ACTION) {
    return CODE_TO_ACTION[code];
  }
  if (key) {
    const normalized = key.toLowerCase();
    if (normalized in KEY_TO_ACTION) {
      return KEY_TO_ACTION[normalized];
    }
  }
  return null;
}

export function getCanonicalKeyToken(code?: string, key?: string): string | null {
  if (code && code.length > 0) return code;
  if (key && key.length > 0) return `key:${key.toLowerCase()}`;
  return null;
}

export function shouldPreventDefaultKey(code?: string, key?: string): boolean {
  if (code && PREVENT_DEFAULT_CODES.has(code)) {
    return true;
  }
  if (key) {
    const lower = key.toLowerCase();
    return (
      lower === "arrowup" ||
      lower === "arrowdown" ||
      lower === "arrowleft" ||
      lower === "arrowright" ||
      lower === " " ||
      lower === "spacebar"
    );
  }
  return false;
}

/**
 * Converts active movement directions into a normalized 2D movement vector.
 * Opposite directions cancel to 0; diagonal vectors have unit length (`1 / Math.SQRT2` per axis).
 */
export function computeMoveVector(held: ReadonlySet<MoveDirection>): MoveVector {
  let x = 0;
  let y = 0;

  if (held.has("left")) x -= 1;
  if (held.has("right")) x += 1;
  if (held.has("up")) y -= 1;
  if (held.has("down")) y += 1;

  if (x !== 0 && y !== 0) {
    const invSqrt2 = 1 / Math.SQRT2;
    return { x: x * invSqrt2, y: y * invSqrt2 };
  }

  return { x, y };
}

/**
 * Returns true if the event target is an editable form element where keyboard input
 * should not trigger game controls.
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === "string") {
    const tag = el.tagName.toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }
  return false;
}
