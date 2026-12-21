import * as Phaser from "phaser";
import {
  ARENA_ASSET_KEYS,
  ARENA_ASSET_URLS,
  ARENA_CONTRACT,
  ARENA_LAYERS,
  assertArenaMatchesSharedConfig,
} from "./arenaData";
import { BasesRenderer } from "./basesRenderer";
import { BeltRenderer } from "./beltRenderer";
import { CameraController } from "./cameraController";
import { MinimapRenderer } from "./minimapRenderer";
import { PlayerRenderer } from "./playerRenderer";
import {
  RENDER_DEPTH,
  type ArenaContract,
  type BaseRenderState,
  type PlayerRenderState,
} from "./types";

/**
 * Queues tilemap + tilesheet assets in Phaser's loader if they aren't cached yet.
 */
export function preloadArenaAssets(scene: Phaser.Scene): void {
  if (!scene.cache.tilemap.exists(ARENA_ASSET_KEYS.tilemap)) {
    scene.load.tilemapTiledJSON(ARENA_ASSET_KEYS.tilemap, ARENA_ASSET_URLS.tilemap);
  }
  if (!scene.textures.exists(ARENA_ASSET_KEYS.tilesetImage)) {
    scene.load.image(ARENA_ASSET_KEYS.tilesetImage, ARENA_ASSET_URLS.tilesetImage);
  }
}

/**
 * Top-level arena renderer that binds the Tiled map, animated belt,
 * base overlays & pedestals, player sprites, camera controller, and minimap.
 */
export class ArenaRenderer {
  private readonly scene: Phaser.Scene;
  private readonly arena: ArenaContract;
  private readonly tilemap: Phaser.Tilemaps.Tilemap;
  private readonly layers: Phaser.Tilemaps.TilemapLayer[] = [];
  private readonly beltRenderer: BeltRenderer;
  private readonly basesRenderer: BasesRenderer;
  private readonly playerRenderer: PlayerRenderer;
  private readonly cameraController: CameraController;
  private readonly minimapRenderer: MinimapRenderer;

  private players: readonly PlayerRenderState[] = [];
  private localPlayerId: string | null = null;

  constructor(scene: Phaser.Scene, arena: ArenaContract = ARENA_CONTRACT) {
    assertArenaMatchesSharedConfig(arena);
    this.scene = scene;
    this.arena = arena;

    // Build tilemap layers from arena.tmj + kenney_topdown_32.png
    this.tilemap = scene.make.tilemap({ key: ARENA_ASSET_KEYS.tilemap });
    const tileset = this.tilemap.addTilesetImage(
      ARENA_ASSET_KEYS.tilesetName,
      ARENA_ASSET_KEYS.tilesetImage,
      arena.tileSize,
      arena.tileSize,
      0,
      0,
    );

    if (!tileset) {
      throw new Error(
        `Failed to bind tileset "${ARENA_ASSET_KEYS.tilesetName}" to arena tilemap`,
      );
    }

    this.cameraController = new CameraController(scene, arena);

    const layerDefs: Array<{ name: string; depth: number }> = [
      { name: ARENA_LAYERS.ground, depth: RENDER_DEPTH.GROUND },
      { name: ARENA_LAYERS.belt, depth: RENDER_DEPTH.BELT_TILE },
      { name: ARENA_LAYERS.props, depth: RENDER_DEPTH.PROPS_TILE },
      { name: ARENA_LAYERS.walls, depth: RENDER_DEPTH.WALLS_TILE },
    ];

    for (const def of layerDefs) {
      const layer = this.tilemap.createLayer(def.name, tileset, 0, 0);
      if (layer) {
        layer.setDepth(def.depth);
        this.layers.push(layer);
        this.cameraController.registerWorldObjects(layer);
      }
    }

    this.beltRenderer = new BeltRenderer(scene, arena.belt);
    this.cameraController.registerWorldObjects(this.beltRenderer.getGameObjects());

    this.basesRenderer = new BasesRenderer(scene, arena.bases);
    this.cameraController.registerWorldObjects(this.basesRenderer.getGameObjects());

    this.playerRenderer = new PlayerRenderer(scene, (obj) => {
      this.cameraController.registerWorldObjects(obj);
    });

    this.minimapRenderer = new MinimapRenderer(scene, arena);
    this.cameraController.registerHudObjects(this.minimapRenderer.getGameObjects());
  }

  public getCameraController(): CameraController {
    return this.cameraController;
  }

  public setLocalPlayerId(playerId: string | null): void {
    this.localPlayerId = playerId;
    this.playerRenderer.setLocalPlayerId(playerId);
    this.syncCameraFollow();
  }

  public setPlayers(players: readonly PlayerRenderState[], deltaMs = 16.67): void {
    this.players = players;
    this.playerRenderer.syncPlayers(players, deltaMs);
    this.syncCameraFollow();
  }

  public setBases(bases: readonly BaseRenderState[]): void {
    this.basesRenderer.setBaseStates(bases);
    this.minimapRenderer.setBaseStates(bases);
  }

  public update(deltaMs: number): void {
    this.beltRenderer.update(deltaMs);
    this.basesRenderer.update();

    const viewportWorld = this.cameraController.getViewportWorldRect();
    this.minimapRenderer.update(this.players, viewportWorld, this.localPlayerId);
  }

  public handleResize(width: number, height: number): void {
    this.cameraController.applyViewportSize(width, height);
    this.minimapRenderer.handleResize(width, height);
  }

  public getPlayerCount(): number {
    return this.playerRenderer.getPlayerCount();
  }

  private syncCameraFollow(): void {
    const target = this.playerRenderer.getFollowTarget(this.localPlayerId);
    if (target) {
      this.cameraController.follow(target);
    } else if (this.cameraController.isFollowing()) {
      this.cameraController.centerOnPlaza();
    }
  }

  public destroy(): void {
    this.beltRenderer.destroy();
    this.basesRenderer.destroy();
    this.playerRenderer.destroy();
    this.minimapRenderer.destroy();
    this.cameraController.destroy();
    for (const layer of this.layers) {
      layer.destroy();
    }
    this.layers.length = 0;
    this.tilemap.destroy();
  }
}
