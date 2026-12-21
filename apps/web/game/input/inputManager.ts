import * as Phaser from "phaser";
import { InputState } from "./inputState";
import { isTypingTarget, shouldPreventDefaultKey } from "./keymap";
import type { ActionListener, GameAction, MoveDirection, MoveVector } from "./types";

export { InputState } from "./inputState";

/**
 * Phaser scene adapter wrapping `InputState`.
 * Binds `scene.input.keyboard` keydown/keyup events, clears held keys on window blur or
 * scene pause, and removes all listeners on `destroy()`.
 */
export class GameInputManager {
  private readonly scene: Phaser.Scene;
  private readonly state = new InputState();
  private readonly onKeyDown: (event: KeyboardEvent) => void;
  private readonly onKeyUp: (event: KeyboardEvent) => void;
  private readonly onWindowBlur: () => void;
  private readonly onScenePause: () => void;
  private destroyed = false;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;

    this.onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (shouldPreventDefaultKey(event.code, event.key)) {
        event.preventDefault();
      }
      this.state.handleKeyDown({
        code: event.code,
        key: event.key,
        repeat: event.repeat,
        timestamp: event.timeStamp,
      });
    };

    this.onKeyUp = (event: KeyboardEvent) => {
      this.state.handleKeyUp({
        code: event.code,
        key: event.key,
      });
    };

    this.onWindowBlur = () => {
      this.state.clear();
    };

    this.onScenePause = () => {
      this.state.clear();
    };

    scene.input.keyboard?.on("keydown", this.onKeyDown);
    scene.input.keyboard?.on("keyup", this.onKeyUp);
    scene.events.on(Phaser.Scenes.Events.PAUSE, this.onScenePause);
    if (typeof window !== "undefined") {
      window.addEventListener("blur", this.onWindowBlur);
    }
  }

  public getMoveVector(): MoveVector {
    return this.state.getMoveVector();
  }

  public isDirectionHeld(direction: MoveDirection): boolean {
    return this.state.isDirectionHeld(direction);
  }

  public onAction(listener: ActionListener): () => void {
    return this.state.onAction(listener);
  }

  public onSpecificAction(
    action: GameAction,
    listener: ActionListener,
  ): () => void {
    return this.state.onSpecificAction(action, listener);
  }

  public clear(): void {
    this.state.clear();
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.state.clear();
    this.scene.input.keyboard?.off("keydown", this.onKeyDown);
    this.scene.input.keyboard?.off("keyup", this.onKeyUp);
    this.scene.events.off(Phaser.Scenes.Events.PAUSE, this.onScenePause);
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", this.onWindowBlur);
    }
  }
}
