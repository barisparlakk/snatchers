import * as Phaser from "phaser";
import { isTypingTarget } from "../input/keymap";
import { DEPOT_COLORS } from "../render/palette";
import { SCENE_KEYS } from "../types";
import { notifySceneActive } from "./sceneHelpers";

/**
 * Thin Phaser hand-off scene for active gameplay.
 * The visible 3D arena is rendered above this canvas by `Arena3DController` in `PlayClient`.
 */
export class GameScene extends Phaser.Scene {
  constructor() {
    super(SCENE_KEYS.Game);
  }

  public create(): void {
    notifySceneActive(this, SCENE_KEYS.Game);
    this.cameras.main.setBackgroundColor(DEPOT_COLORS.ink);

    const shouldIgnoreKey = (event?: KeyboardEvent): boolean => {
      if (!event) return false;
      if (event.metaKey || event.ctrlKey || event.altKey) return true;
      return isTypingTarget(event.target);
    };

    const goToResults = (event?: KeyboardEvent) => {
      if (shouldIgnoreKey(event)) return;
      if (!this.scene.isActive(SCENE_KEYS.Game)) return;
      this.scene.start(SCENE_KEYS.Results);
    };

    const goToLobby = (event?: KeyboardEvent) => {
      if (shouldIgnoreKey(event)) return;
      if (!this.scene.isActive(SCENE_KEYS.Game)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    this.input.keyboard?.on("keydown-R", goToResults);
    this.input.keyboard?.on("keydown-L", goToLobby);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off("keydown-R", goToResults);
      this.input.keyboard?.off("keydown-L", goToLobby);
    });
  }
}
