export type MoveDirection = "up" | "down" | "left" | "right";

/**
 * Action keys from docs/GAME_DESIGN.md §4:
 * - `interact` (E): buy / grab / place / drop
 * - `tag` (Space): tag a carrier of your creature
 * - `lockDoor` (Q): remote-lock your base door
 * - `buyInsurance` (1): buy pedestal insurance in own base
 */
export type GameAction = "interact" | "tag" | "lockDoor" | "buyInsurance";

export interface MoveVector {
  readonly x: number;
  readonly y: number;
}

export interface ActionEvent {
  readonly action: GameAction;
  readonly timestamp: number;
}

export type ActionListener = (event: ActionEvent) => void;

export interface KeyEventLike {
  readonly code?: string;
  readonly key?: string;
  readonly repeat?: boolean;
  readonly timestamp?: number;
}

export const KEY_BINDINGS = {
  move: {
    up: ["KeyW", "ArrowUp"],
    down: ["KeyS", "ArrowDown"],
    left: ["KeyA", "ArrowLeft"],
    right: ["KeyD", "ArrowRight"],
  },
  actions: {
    interact: ["KeyE"],
    tag: ["Space"],
    lockDoor: ["KeyQ"],
    buyInsurance: ["Digit1"],
  },
} as const;
