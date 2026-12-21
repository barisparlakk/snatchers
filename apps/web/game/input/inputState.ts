import {
  computeMoveVector,
  getCanonicalKeyToken,
  resolveGameAction,
  resolveMoveDirection,
} from "./keymap";
import type {
  ActionEvent,
  ActionListener,
  GameAction,
  KeyEventLike,
  MoveDirection,
  MoveVector,
} from "./types";

/**
 * Pure, DOM/Phaser-free input state machine implementing the GAME_DESIGN §4 keymap
 * plus analog stick movement and programmatic action triggers (for touch controls).
 * Tracks held physical movement keys (so releasing W while holding ArrowUp keeps moving up),
 * normalizes diagonal movement, and dispatches edge-triggered action events.
 */
export class InputState {
  private readonly heldMoveKeys = new Map<string, MoveDirection>();
  private readonly actionListeners = new Set<ActionListener>();
  private analogMove: MoveVector | null = null;

  public handleKeyDown(event: KeyEventLike): GameAction | null {
    const dir = resolveMoveDirection(event.code, event.key);
    if (dir !== null) {
      const token = getCanonicalKeyToken(event.code, event.key);
      if (token) {
        this.heldMoveKeys.set(token, dir);
      }
      return null;
    }

    if (event.repeat) {
      return null;
    }

    const action = resolveGameAction(event.code, event.key);
    if (action !== null) {
      this.triggerAction(action, event.timestamp);
      return action;
    }

    return null;
  }

  public handleKeyUp(event: KeyEventLike): void {
    const token = getCanonicalKeyToken(event.code, event.key);
    if (token && this.heldMoveKeys.has(token)) {
      this.heldMoveKeys.delete(token);
      return;
    }
    const dir = resolveMoveDirection(event.code, event.key);
    if (dir !== null && !event.code) {
      for (const [keyToken, heldDir] of this.heldMoveKeys.entries()) {
        if (heldDir === dir) {
          this.heldMoveKeys.delete(keyToken);
        }
      }
    }
  }

  /**
   * Sets an analog movement vector (e.g. virtual touch joystick).
   * Magnitude is clamped to 1 while preserving partial tilt (< 1).
   * Passing `null` or a zero vector clears the analog override so keyboard input resumes.
   */
  public setAnalogMove(vector: MoveVector | null): void {
    if (!vector || !Number.isFinite(vector.x) || !Number.isFinite(vector.y)) {
      this.analogMove = null;
      return;
    }

    const mag = Math.hypot(vector.x, vector.y);
    if (mag === 0 || !Number.isFinite(mag)) {
      this.analogMove = null;
      return;
    }

    if (mag > 1) {
      this.analogMove = { x: vector.x / mag, y: vector.y / mag };
    } else {
      this.analogMove = { x: vector.x, y: vector.y };
    }
  }

  /**
   * Dispatches a game action to all registered action listeners, identical to a key press.
   */
  public triggerAction(action: GameAction, timestamp?: number): void {
    const payload: ActionEvent = {
      action,
      timestamp: timestamp ?? Date.now(),
    };
    for (const listener of this.actionListeners) {
      listener(payload);
    }
  }

  public clear(): void {
    this.heldMoveKeys.clear();
    this.analogMove = null;
  }

  public isDirectionHeld(direction: MoveDirection): boolean {
    for (const dir of this.heldMoveKeys.values()) {
      if (dir === direction) return true;
    }
    return false;
  }

  public getHeldDirections(): Set<MoveDirection> {
    return new Set(this.heldMoveKeys.values());
  }

  public getMoveVector(): MoveVector {
    if (this.analogMove !== null) {
      return { x: this.analogMove.x, y: this.analogMove.y };
    }
    return computeMoveVector(this.getHeldDirections());
  }

  public onAction(listener: ActionListener): () => void {
    this.actionListeners.add(listener);
    return () => {
      this.actionListeners.delete(listener);
    };
  }

  public onSpecificAction(
    action: GameAction,
    listener: ActionListener,
  ): () => void {
    return this.onAction((event) => {
      if (event.action === action) {
        listener(event);
      }
    });
  }
}
