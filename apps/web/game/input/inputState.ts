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
 * Pure, DOM/Phaser-free keyboard input state machine implementing the GAME_DESIGN §4 keymap.
 * Tracks held physical movement keys (so releasing W while holding ArrowUp keeps moving up),
 * normalizes diagonal movement, and dispatches edge-triggered action events.
 */
export class InputState {
  private readonly heldMoveKeys = new Map<string, MoveDirection>();
  private readonly actionListeners = new Set<ActionListener>();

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
      const payload: ActionEvent = {
        action,
        timestamp: event.timestamp ?? Date.now(),
      };
      for (const listener of this.actionListeners) {
        listener(payload);
      }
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

  public clear(): void {
    this.heldMoveKeys.clear();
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
