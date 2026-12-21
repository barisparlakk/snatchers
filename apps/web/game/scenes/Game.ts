import * as Phaser from "phaser";
import { BASE_SPEED_PX_PER_SEC } from "shared";
import {
  ARENA_CONTRACT,
  ArenaRenderer,
  MockPlayerSimulation,
  isMockModeEnabled,
  preloadArenaAssets,
  type BaseRenderState,
  type PlayerRenderState,
} from "../render";
import { SCENE_KEYS } from "../types";
import { notifySceneActive } from "./sceneHelpers";

const FREE_PAN_SPEED_MULTIPLIER = 1.8;

export class GameScene extends Phaser.Scene {
  private arenaRenderer: ArenaRenderer | null = null;
  private mockSim: MockPlayerSimulation | null = null;
  private panKeys: {
    up?: Phaser.Input.Keyboard.Key;
    down?: Phaser.Input.Keyboard.Key;
    left?: Phaser.Input.Keyboard.Key;
    right?: Phaser.Input.Keyboard.Key;
    w?: Phaser.Input.Keyboard.Key;
    a?: Phaser.Input.Keyboard.Key;
    s?: Phaser.Input.Keyboard.Key;
    d?: Phaser.Input.Keyboard.Key;
  } = {};

  constructor() {
    super(SCENE_KEYS.Game);
  }

  public preload(): void {
    preloadArenaAssets(this);
  }

  public create(): void {
    notifySceneActive(this, SCENE_KEYS.Game);

    this.arenaRenderer = new ArenaRenderer(this, ARENA_CONTRACT);

    const onResize = (gameSize: Phaser.Structs.Size) => {
      this.arenaRenderer?.handleResize(gameSize.width, gameSize.height);
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, onResize);

    const goToResults = () => {
      if (!this.scene.isActive(SCENE_KEYS.Game)) return;
      this.scene.start(SCENE_KEYS.Results);
    };

    const goToLobby = () => {
      if (!this.scene.isActive(SCENE_KEYS.Game)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    this.input.keyboard?.on("keydown-R", goToResults);
    this.input.keyboard?.on("keydown-L", goToLobby);

    const mockKeyCleanup: Array<() => void> = [];

    if (isMockModeEnabled()) {
      this.mockSim = new MockPlayerSimulation(ARENA_CONTRACT);
      this.arenaRenderer.setLocalPlayerId(this.mockSim.getLocalPlayerId());
      this.arenaRenderer.setPlayers(this.mockSim.getSnapshot(), 16.67);

      const onTab = (event: KeyboardEvent) => {
        event.preventDefault();
        if (!this.mockSim || !this.arenaRenderer) return;
        const nextId = this.mockSim.cycleLocalPlayer();
        this.arenaRenderer.setLocalPlayerId(nextId);
      };
      this.input.keyboard?.on("keydown-TAB", onTab);
      mockKeyCleanup.push(() => this.input.keyboard?.off("keydown-TAB", onTab));

      const numberKeys = ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX"] as const;
      numberKeys.forEach((keyName, idx) => {
        const handler = () => {
          if (!this.mockSim || !this.arenaRenderer) return;
          this.mockSim.setLocalIndex(idx);
          this.arenaRenderer.setLocalPlayerId(this.mockSim.getLocalPlayerId());
        };
        this.input.keyboard?.on(`keydown-${keyName}`, handler);
        mockKeyCleanup.push(() => this.input.keyboard?.off(`keydown-${keyName}`, handler));
      });
    } else if (this.input.keyboard) {
      this.panKeys = {
        up: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.UP),
        down: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.DOWN),
        left: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.LEFT),
        right: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.RIGHT),
        w: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.W),
        a: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.A),
        s: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.S),
        d: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.D),
      };
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
      this.input.keyboard?.off("keydown-R", goToResults);
      this.input.keyboard?.off("keydown-L", goToLobby);
      for (const cleanup of mockKeyCleanup) {
        cleanup();
      }
      this.panKeys = {};
      this.mockSim = null;
      this.arenaRenderer?.destroy();
      this.arenaRenderer = null;
    });
  }

  public update(_time: number, delta: number): void {
    if (!this.arenaRenderer) return;

    if (this.mockSim) {
      const players = this.mockSim.step(delta);
      this.arenaRenderer.setPlayers(players, delta);
    } else {
      this.handleFreeCameraPan(delta);
    }

    this.arenaRenderer.update(delta);
  }

  /**
   * Feeds decoded player states into the arena renderer (used by netcode).
   */
  public setPlayers(players: readonly PlayerRenderState[], deltaMs = 16.67): void {
    this.arenaRenderer?.setPlayers(players, deltaMs);
  }

  public setLocalPlayerId(playerId: string | null): void {
    this.arenaRenderer?.setLocalPlayerId(playerId);
  }

  public setBases(bases: readonly BaseRenderState[]): void {
    this.arenaRenderer?.setBases(bases);
  }

  public getArenaRenderer(): ArenaRenderer | null {
    return this.arenaRenderer;
  }

  private handleFreeCameraPan(deltaMs: number): void {
    if (!this.arenaRenderer) return;
    const cam = this.arenaRenderer.getCameraController();
    if (cam.isFollowing()) return;

    let vx = 0;
    let vy = 0;
    if (this.panKeys.left?.isDown || this.panKeys.a?.isDown) vx -= 1;
    if (this.panKeys.right?.isDown || this.panKeys.d?.isDown) vx += 1;
    if (this.panKeys.up?.isDown || this.panKeys.w?.isDown) vy -= 1;
    if (this.panKeys.down?.isDown || this.panKeys.s?.isDown) vy += 1;

    if (vx === 0 && vy === 0) return;

    const len = Math.hypot(vx, vy);
    const step = (BASE_SPEED_PX_PER_SEC * FREE_PAN_SPEED_MULTIPLIER * deltaMs) / 1000;
    cam.panBy((vx / len) * step, (vy / len) * step);
  }
}
