import * as Phaser from "phaser";
import { ARENA_COLORS } from "./palette";
import type { ArenaContract, ArenaRect } from "./types";

const FOLLOW_LERP = 0.14;
const DESKTOP_MIN_WIDTH = 768;
const MOBILE_INTEGER_TILE_ZOOM = 0.75;

/**
 * Keeps 1:1 pixel crispness (32px tiles) on desktop (>= 768px) and uses an
 * exact 0.75 zoom (24px integer tiles) on narrow viewports (e.g. 375px) to
 * avoid WebGL fractional tile-seam artifacts while showing more of the arena.
 */
export function computeResponsiveZoom(viewportWidth: number): number {
  return viewportWidth >= DESKTOP_MIN_WIDTH ? 1 : MOBILE_INTEGER_TILE_ZOOM;
}

export function clampWorldRect(rect: ArenaRect, worldWidth: number, worldHeight: number): ArenaRect {
  const x = Math.max(0, Math.min(worldWidth, rect.x));
  const y = Math.max(0, Math.min(worldHeight, rect.y));
  const maxW = Math.max(0, worldWidth - x);
  const maxH = Math.max(0, worldHeight - y);
  return {
    x,
    y,
    w: Math.min(maxW, Math.max(0, rect.w)),
    h: Math.min(maxH, Math.max(0, rect.h)),
  };
}

/**
 * Manages the world main camera (bounds, smooth follow, responsive zoom)
 * and a dedicated zoom=1 HUD camera for crisp minimap & screen-space UI.
 */
export class CameraController {
  private readonly scene: Phaser.Scene;
  private readonly arena: ArenaContract;
  public readonly mainCamera: Phaser.Cameras.Scene2D.Camera;
  public readonly hudCamera: Phaser.Cameras.Scene2D.Camera;
  private followedTarget: Phaser.GameObjects.GameObject | null = null;

  constructor(scene: Phaser.Scene, arena: ArenaContract) {
    this.scene = scene;
    this.arena = arena;

    this.mainCamera = scene.cameras.main;
    this.mainCamera.setBackgroundColor(ARENA_COLORS.canvasVoid);
    this.mainCamera.setBounds(0, 0, arena.widthPx, arena.heightPx);
    this.mainCamera.setRoundPixels(true);

    this.hudCamera = scene.cameras.add(0, 0, scene.scale.width, scene.scale.height, false, "hud");
    this.hudCamera.setScroll(0, 0);
    this.hudCamera.setZoom(1);
    this.hudCamera.setRoundPixels(true);

    this.applyViewportSize(scene.scale.width, scene.scale.height);
    this.centerOnPlaza();
  }

  public registerWorldObjects(objects: Phaser.GameObjects.GameObject | Phaser.GameObjects.GameObject[]): void {
    this.hudCamera.ignore(objects);
  }

  public registerHudObjects(objects: Phaser.GameObjects.GameObject | Phaser.GameObjects.GameObject[]): void {
    this.mainCamera.ignore(objects);
  }

  public centerOnPlaza(): void {
    this.stopFollow();
    const cx = this.arena.plaza.pxRect.x + this.arena.plaza.pxRect.w / 2;
    const cy = this.arena.plaza.pxRect.y + this.arena.plaza.pxRect.h / 2;
    this.mainCamera.centerOn(cx, cy);
  }

  public follow(target: Phaser.GameObjects.GameObject): void {
    if (this.followedTarget === target) return;
    this.followedTarget = target;
    this.mainCamera.startFollow(target, true, FOLLOW_LERP, FOLLOW_LERP);
  }

  public stopFollow(): void {
    if (!this.followedTarget) return;
    this.followedTarget = null;
    this.mainCamera.stopFollow();
  }

  public isFollowing(): boolean {
    return this.followedTarget !== null;
  }

  public panBy(dx: number, dy: number): void {
    if (this.followedTarget) return;
    this.mainCamera.scrollX += dx;
    this.mainCamera.scrollY += dy;
  }

  public applyViewportSize(width: number, height: number): void {
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));

    this.mainCamera.setViewport(0, 0, safeW, safeH);
    this.mainCamera.setZoom(computeResponsiveZoom(safeW));

    this.hudCamera.setViewport(0, 0, safeW, safeH);
    this.hudCamera.setScroll(0, 0);
    this.hudCamera.setZoom(1);
  }

  public getViewportWorldRect(): ArenaRect {
    const view = this.mainCamera.worldView;
    const raw: ArenaRect =
      view.width > 0 && view.height > 0
        ? { x: view.x, y: view.y, w: view.width, h: view.height }
        : {
            x: this.mainCamera.scrollX,
            y: this.mainCamera.scrollY,
            w: this.mainCamera.width / this.mainCamera.zoom,
            h: this.mainCamera.height / this.mainCamera.zoom,
          };
    return clampWorldRect(raw, this.arena.widthPx, this.arena.heightPx);
  }

  public destroy(): void {
    this.stopFollow();
    if (this.scene.cameras && this.hudCamera) {
      this.scene.cameras.remove(this.hudCamera, true);
    }
  }
}
