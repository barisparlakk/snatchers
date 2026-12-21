import * as Phaser from "phaser";
import { SCENE_KEYS } from "../types";
import {
  createPlaceholderLayout,
  notifySceneActive,
  readRoomId,
} from "./sceneHelpers";

const AUTO_ADVANCE_MS = 450;

export class BootScene extends Phaser.Scene {
  private advanceTimer?: Phaser.Time.TimerEvent;
  private progressBar?: Phaser.GameObjects.Graphics;
  private loadProgress = 0;

  constructor() {
    super(SCENE_KEYS.Boot);
  }

  preload(): void {
    this.loadProgress = 0;

    this.load.on(Phaser.Loader.Events.PROGRESS, (value: number) => {
      this.loadProgress = value;
      this.drawProgressBar(this.scale.width, this.scale.height);
    });

    this.load.on(Phaser.Loader.Events.COMPLETE, () => {
      this.loadProgress = 1;
      this.drawProgressBar(this.scale.width, this.scale.height);
    });
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Boot);

    const roomId = readRoomId(this);
    this.loadProgress = 1;

    createPlaceholderLayout(this, {
      sceneName: SCENE_KEYS.Boot,
      backgroundColor: 0x0f172a,
      accentColor: "#38bdf8",
      subtitle: `Room: ${roomId} · Loading assets`,
      hint: "Advancing to Lobby (click or press Enter / Space to skip)",
    });

    this.progressBar = this.add.graphics();
    this.drawProgressBar(this.scale.width, this.scale.height);

    const onResize = (gameSize: Phaser.Structs.Size) => {
      this.drawProgressBar(gameSize.width, gameSize.height);
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, onResize);

    const goToLobby = () => {
      if (!this.scene.isActive(SCENE_KEYS.Boot)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    this.input.once(Phaser.Input.Events.POINTER_DOWN, goToLobby);
    this.input.keyboard?.once("keydown-ENTER", goToLobby);
    this.input.keyboard?.once("keydown-SPACE", goToLobby);

    this.advanceTimer = this.time.delayedCall(AUTO_ADVANCE_MS, goToLobby);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
      this.input.off(Phaser.Input.Events.POINTER_DOWN, goToLobby);
      this.input.keyboard?.off("keydown-ENTER", goToLobby);
      this.input.keyboard?.off("keydown-SPACE", goToLobby);
      this.advanceTimer?.remove(false);
      this.advanceTimer = undefined;
      this.progressBar = undefined;
    });
  }

  private drawProgressBar(width: number, height: number): void {
    if (!this.progressBar) return;

    const barWidth = Math.min(260, Math.max(120, width - 80));
    const barHeight = 8;
    const x = width / 2 - barWidth / 2;
    const y = height / 2 + 122;

    this.progressBar.clear();
    this.progressBar.fillStyle(0x1e293b, 1);
    this.progressBar.fillRect(x, y, barWidth, barHeight);
    this.progressBar.fillStyle(0x38bdf8, 1);
    this.progressBar.fillRect(x, y, barWidth * Phaser.Math.Clamp(this.loadProgress, 0, 1), barHeight);
  }
}
