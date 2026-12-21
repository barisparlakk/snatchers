import * as Phaser from "phaser";
import { SCENE_KEYS } from "../types";
import {
  createPlaceholderLayout,
  notifySceneActive,
  readRoomId,
} from "./sceneHelpers";

export class GameScene extends Phaser.Scene {
  constructor() {
    super(SCENE_KEYS.Game);
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Game);

    const roomId = readRoomId(this);

    createPlaceholderLayout(this, {
      sceneName: SCENE_KEYS.Game,
      backgroundColor: 0x132419,
      accentColor: "#4ade80",
      subtitle: `Room: ${roomId} · Arena active (placeholder)`,
      hint: "Press R for Results (debug) · Press L for Lobby",
    });

    const goToResults = () => {
      if (!this.scene.isActive(SCENE_KEYS.Game)) return;
      this.scene.start(SCENE_KEYS.Results);
    };

    const goToLobby = () => {
      if (!this.scene.isActive(SCENE_KEYS.Game)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    this.input.keyboard?.once("keydown-R", goToResults);
    this.input.keyboard?.once("keydown-L", goToLobby);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off("keydown-R", goToResults);
      this.input.keyboard?.off("keydown-L", goToLobby);
    });
  }
}
