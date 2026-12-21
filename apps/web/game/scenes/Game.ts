import * as Phaser from "phaser";
import { BASE_SPEED_PX_PER_SEC, DOOR_LOCK_DURATION_MS } from "shared";
import { GameInputManager } from "../input";
import { LocalMovementController, type BaseAccessState } from "../physics";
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
  private inputManager: GameInputManager | null = null;
  private mockSim: MockPlayerSimulation | null = null;
  private localMovement: LocalMovementController | null = null;
  private mockLockedBases = new Set<number>();
  private mockCarrying = false;

  constructor() {
    super(SCENE_KEYS.Game);
  }

  public preload(): void {
    preloadArenaAssets(this);
  }

  public create(): void {
    notifySceneActive(this, SCENE_KEYS.Game);

    this.arenaRenderer = new ArenaRenderer(this, ARENA_CONTRACT);
    this.inputManager = new GameInputManager(this);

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

    const mockCleanup: Array<() => void> = [];

    if (isMockModeEnabled()) {
      this.mockSim = new MockPlayerSimulation(ARENA_CONTRACT);
      this.mockLockedBases.clear();
      this.mockCarrying = false;

      const syncLocalFromSnapshot = () => {
        if (!this.mockSim) return;
        const localId = this.mockSim.getLocalPlayerId();
        const local = this.mockSim.getSnapshot().find((p) => p.id === localId);
        if (!local) return;
        this.localMovement = new LocalMovementController(
          local.x,
          local.y,
          local.facingX ?? 0,
          local.facingY ?? 1,
        );
      };

      const syncMockBases = () => {
        if (!this.arenaRenderer) return;
        const states: BaseRenderState[] = ARENA_CONTRACT.bases.map((base) => {
          const locked = this.mockLockedBases.has(base.index);
          return {
            baseIndex: base.index,
            active: true,
            lockRemainingMs: locked ? DOOR_LOCK_DURATION_MS : 0,
            lockDurationMs: DOOR_LOCK_DURATION_MS,
          };
        });
        this.arenaRenderer.setBases(states);
      };

      syncLocalFromSnapshot();
      this.arenaRenderer.setLocalPlayerId(this.mockSim.getLocalPlayerId());
      this.arenaRenderer.setPlayers(this.buildMockPlayers(this.mockSim.getSnapshot()), 16.67);
      syncMockBases();
      this.syncMockDataset(null);

      // Dev-only (?mock=1): Tab cycles which mock player is keyboard-controlled
      const onTab = (event: KeyboardEvent) => {
        event.preventDefault();
        if (!this.mockSim || !this.arenaRenderer) return;
        const nextId = this.mockSim.cycleLocalPlayer();
        syncLocalFromSnapshot();
        this.arenaRenderer.setLocalPlayerId(nextId);
        this.syncMockDataset(null);
      };
      this.input.keyboard?.on("keydown-TAB", onTab);
      mockCleanup.push(() => this.input.keyboard?.off("keydown-TAB", onTab));

      // Dev-only (?mock=1): K toggles door locks on all rival bases for movement collision testing
      const onToggleRivalLocks = () => {
        if (!this.mockSim) return;
        const localBaseIndex = this.getMockLocalBaseIndex();
        if (this.mockLockedBases.size > 0) {
          this.mockLockedBases.clear();
        } else {
          for (const base of ARENA_CONTRACT.bases) {
            if (base.index !== localBaseIndex) {
              this.mockLockedBases.add(base.index);
            }
          }
        }
        syncMockBases();
        this.syncMockDataset(null);
      };
      this.input.keyboard?.on("keydown-K", onToggleRivalLocks);
      mockCleanup.push(() => this.input.keyboard?.off("keydown-K", onToggleRivalLocks));

      // Dev-only (?mock=1): C toggles carrying state to test carry speed (CARRYING_SPEED_PX_PER_SEC vs BASE_SPEED_PX_PER_SEC)
      const onToggleCarrying = () => {
        this.mockCarrying = !this.mockCarrying;
        this.syncMockDataset(null);
      };
      this.input.keyboard?.on("keydown-C", onToggleCarrying);
      mockCleanup.push(() => this.input.keyboard?.off("keydown-C", onToggleCarrying));

      const unsubscribeActions = this.inputManager.onAction((evt) => {
        const canvas = this.game.canvas;
        if (canvas) {
          canvas.dataset.mockLastAction = evt.action;
        }
      });
      mockCleanup.push(unsubscribeActions);
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
      this.input.keyboard?.off("keydown-R", goToResults);
      this.input.keyboard?.off("keydown-L", goToLobby);
      for (const cleanup of mockCleanup) {
        cleanup();
      }
      this.clearMockDataset();
      this.inputManager?.destroy();
      this.inputManager = null;
      this.localMovement = null;
      this.mockLockedBases.clear();
      this.mockCarrying = false;
      this.mockSim = null;
      this.arenaRenderer?.destroy();
      this.arenaRenderer = null;
    });
  }

  public update(_time: number, delta: number): void {
    if (!this.arenaRenderer) return;

    if (this.mockSim && this.localMovement && this.inputManager) {
      const simPlayers = this.mockSim.step(delta);
      const localBaseIndex = this.getMockLocalBaseIndex();
      const basesAccess: BaseAccessState[] = ARENA_CONTRACT.bases.map((base) => ({
        baseIndex: base.index,
        active: true,
        locked: this.mockLockedBases.has(base.index),
      }));

      const stepResult = this.localMovement.step(
        this.inputManager.getMoveVector(),
        delta,
        {
          playerBaseIndex: localBaseIndex,
          carrying: this.mockCarrying,
          bases: basesAccess,
          arena: ARENA_CONTRACT,
        },
      );

      this.arenaRenderer.setPlayers(this.buildMockPlayers(simPlayers), delta);
      this.syncMockDataset(stepResult.blockedReason);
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

  public getInputManager(): GameInputManager | null {
    return this.inputManager;
  }

  private getMockLocalBaseIndex(): number {
    if (!this.mockSim) return 0;
    const localId = this.mockSim.getLocalPlayerId();
    const local = this.mockSim.getSnapshot().find((p) => p.id === localId);
    return local?.baseIndex ?? 0;
  }

  private buildMockPlayers(
    simPlayers: readonly PlayerRenderState[],
  ): readonly PlayerRenderState[] {
    if (!this.mockSim || !this.localMovement) return simPlayers;
    const localId = this.mockSim.getLocalPlayerId();
    const localState = this.localMovement.getState();
    return simPlayers.map((player) =>
      player.id === localId
        ? {
            ...player,
            x: localState.x,
            y: localState.y,
            facingX: localState.facingX,
            facingY: localState.facingY,
            carrying: this.mockCarrying,
            isLocal: true,
          }
        : player,
    );
  }

  private syncMockDataset(blockedReason: string | null): void {
    const canvas = this.game.canvas;
    if (!canvas || !this.localMovement) return;
    const pos = this.localMovement.getPosition();
    canvas.dataset.mockLocalPos = `${pos.x},${pos.y}`;
    canvas.dataset.mockLocalBase = String(this.getMockLocalBaseIndex());
    canvas.dataset.mockLockedBases = [...this.mockLockedBases].sort((a, b) => a - b).join(",");
    canvas.dataset.mockCarrying = this.mockCarrying ? "1" : "0";
    canvas.dataset.mockBlockedReason = blockedReason ?? "";
  }

  private clearMockDataset(): void {
    const canvas = this.game.canvas;
    if (!canvas) return;
    delete canvas.dataset.mockLocalPos;
    delete canvas.dataset.mockLocalBase;
    delete canvas.dataset.mockLockedBases;
    delete canvas.dataset.mockCarrying;
    delete canvas.dataset.mockBlockedReason;
    delete canvas.dataset.mockLastAction;
  }

  private handleFreeCameraPan(deltaMs: number): void {
    if (!this.arenaRenderer || !this.inputManager) return;
    const cam = this.arenaRenderer.getCameraController();
    if (cam.isFollowing()) return;

    const move = this.inputManager.getMoveVector();
    if (move.x === 0 && move.y === 0) return;

    const step = (BASE_SPEED_PX_PER_SEC * FREE_PAN_SPEED_MULTIPLIER * deltaMs) / 1000;
    cam.panBy(move.x * step, move.y * step);
  }
}
