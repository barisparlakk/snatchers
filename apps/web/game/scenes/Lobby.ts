import * as Phaser from "phaser";
import { SCENE_KEYS } from "../types";
import {
  createPlaceholderLayout,
  notifySceneActive,
  readRoomId,
} from "./sceneHelpers";

export class LobbyScene extends Phaser.Scene {
  constructor() {
    super(SCENE_KEYS.Lobby);
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Lobby);

    const roomId = readRoomId(this);

    createPlaceholderLayout(this, {
      sceneName: SCENE_KEYS.Lobby,
      backgroundColor: 0x10252b,
      accentColor: "#2dd4bf",
      subtitle: `Room: ${roomId} · Waiting for players`,
      hint: "Click anywhere or press Enter / Space to enter Game",
    });

    const startGame = () => {
      if (!this.scene.isActive(SCENE_KEYS.Lobby)) return;
      this.scene.start(SCENE_KEYS.Game);
    };

    this.input.once(Phaser.Input.Events.POINTER_DOWN, startGame);
    this.input.keyboard?.once("keydown-ENTER", startGame);
    this.input.keyboard?.once("keydown-SPACE", startGame);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.off(Phaser.Input.Events.POINTER_DOWN, startGame);
      this.input.keyboard?.off("keydown-ENTER", startGame);
      this.input.keyboard?.off("keydown-SPACE", startGame);
    });
  }
}
