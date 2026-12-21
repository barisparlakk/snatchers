import * as Phaser from "phaser";
import { SCENE_KEYS } from "../types";
import {
  createPlaceholderLayout,
  notifySceneActive,
  readRoomId,
} from "./sceneHelpers";

export class ResultsScene extends Phaser.Scene {
  constructor() {
    super(SCENE_KEYS.Results);
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Results);

    const roomId = readRoomId(this);

    createPlaceholderLayout(this, {
      sceneName: SCENE_KEYS.Results,
      backgroundColor: 0x261623,
      accentColor: "#f472b6",
      subtitle: `Room: ${roomId} · Round complete`,
      hint: "Click or press Enter / Space for Lobby · Press G for Game",
    });

    const goToLobby = () => {
      if (!this.scene.isActive(SCENE_KEYS.Results)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    const goToGame = () => {
      if (!this.scene.isActive(SCENE_KEYS.Results)) return;
      this.scene.start(SCENE_KEYS.Game);
    };

    this.input.once(Phaser.Input.Events.POINTER_DOWN, goToLobby);
    this.input.keyboard?.once("keydown-ENTER", goToLobby);
    this.input.keyboard?.once("keydown-SPACE", goToLobby);
    this.input.keyboard?.once("keydown-G", goToGame);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.off(Phaser.Input.Events.POINTER_DOWN, goToLobby);
      this.input.keyboard?.off("keydown-ENTER", goToLobby);
      this.input.keyboard?.off("keydown-SPACE", goToLobby);
      this.input.keyboard?.off("keydown-G", goToGame);
    });
  }
}
