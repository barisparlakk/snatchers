import * as Phaser from "phaser";
import { ARENA_COLORS, getBaseColorTheme } from "./palette";
import {
  RENDER_DEPTH,
  type ArenaContract,
  type ArenaPx,
  type ArenaRect,
  type BaseRenderState,
  type PlayerRenderState,
} from "./types";

export interface MinimapLayout {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly padding: number;
}

/**
 * Computes responsive top-right minimap placement while preserving the arena's
 * exact aspect ratio and staying comfortably inside narrow 375px screens.
 */
export function computeMinimapLayout(
  viewportWidth: number,
  viewportHeight: number,
  worldWidthPx: number,
  worldHeightPx: number,
): MinimapLayout {
  const aspect = worldWidthPx / Math.max(1, worldHeightPx);

  let width: number;
  let margin: number;
  if (viewportWidth >= 900) {
    width = 192;
    margin = 16;
  } else if (viewportWidth >= 560) {
    width = 156;
    margin = 12;
  } else {
    width = Math.min(126, Math.max(96, Math.floor(viewportWidth * 0.32)));
    margin = 10;
  }

  let height = Math.round(width / aspect);
  const maxHeight = Math.max(60, Math.floor(viewportHeight * 0.28));
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height * aspect);
  }

  const padding = 4;
  const innerW = Math.max(1, width - padding * 2);
  const innerH = Math.max(1, height - padding * 2);

  return {
    x: Math.max(margin, Math.floor(viewportWidth - width - margin)),
    y: margin,
    width,
    height,
    scaleX: innerW / Math.max(1, worldWidthPx),
    scaleY: innerH / Math.max(1, worldHeightPx),
    padding,
  };
}

export function worldToMinimapPoint(layout: MinimapLayout, worldX: number, worldY: number): ArenaPx {
  return {
    x: layout.x + layout.padding + worldX * layout.scaleX,
    y: layout.y + layout.padding + worldY * layout.scaleY,
  };
}

export function worldRectToMinimapRect(layout: MinimapLayout, rect: ArenaRect): ArenaRect {
  return {
    x: layout.x + layout.padding + rect.x * layout.scaleX,
    y: layout.y + layout.padding + rect.y * layout.scaleY,
    w: rect.w * layout.scaleX,
    h: rect.h * layout.scaleY,
  };
}

/**
 * Lightweight schematic minimap rendered on the dedicated HUD camera.
 * Static arena geometry is only redrawn on resize or base-activity changes;
 * per-frame updates only draw player dots and the active camera viewport box.
 */
export class MinimapRenderer {
  private readonly arena: ArenaContract;
  private readonly staticGraphics: Phaser.GameObjects.Graphics;
  private readonly dynamicGraphics: Phaser.GameObjects.Graphics;
  private readonly activeBases = new Map<number, boolean>();
  private layout: MinimapLayout;

  constructor(scene: Phaser.Scene, arena: ArenaContract) {
    this.arena = arena;
    for (const base of arena.bases) {
      this.activeBases.set(base.index, true);
    }

    this.staticGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.HUD);
    this.dynamicGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.HUD + 1);

    this.layout = computeMinimapLayout(
      scene.scale.width,
      scene.scale.height,
      arena.widthPx,
      arena.heightPx,
    );
    this.drawStaticMap();
  }

  public getGameObjects(): Phaser.GameObjects.GameObject[] {
    return [this.staticGraphics, this.dynamicGraphics];
  }

  public getLayout(): MinimapLayout {
    return this.layout;
  }

  public handleResize(viewportWidth: number, viewportHeight: number): void {
    this.layout = computeMinimapLayout(
      viewportWidth,
      viewportHeight,
      this.arena.widthPx,
      this.arena.heightPx,
    );
    this.drawStaticMap();
  }

  public setBaseStates(states: readonly BaseRenderState[]): void {
    const incoming = new Map<number, boolean>();
    for (const st of states) {
      incoming.set(st.baseIndex, st.active);
    }
    let changed = false;
    for (const base of this.arena.bases) {
      const next = incoming.get(base.index) ?? false;
      if (this.activeBases.get(base.index) !== next) {
        this.activeBases.set(base.index, next);
        changed = true;
      }
    }
    if (changed) {
      this.drawStaticMap();
    }
  }

  public update(
    players: readonly PlayerRenderState[],
    cameraViewportWorld: ArenaRect,
    localPlayerId: string | null,
  ): void {
    const g = this.dynamicGraphics;
    g.clear();

    // Camera viewport frame
    const vp = worldRectToMinimapRect(this.layout, cameraViewportWorld);
    g.lineStyle(1.5, ARENA_COLORS.minimapViewport, 0.88);
    g.strokeRect(vp.x, vp.y, vp.w, vp.h);

    // Player pips
    for (const player of players) {
      const pt = worldToMinimapPoint(this.layout, player.x, player.y);
      const theme = getBaseColorTheme(player.baseIndex);
      const isLocal = Boolean(player.isLocal || (localPlayerId !== null && player.id === localPlayerId));

      if (isLocal) {
        g.fillStyle(ARENA_COLORS.localRing, 1);
        g.fillCircle(pt.x, pt.y, 4.5);
        g.fillStyle(theme.fill, 1);
        g.fillCircle(pt.x, pt.y, 2.8);
      } else {
        g.fillStyle(0x090d14, 0.9);
        g.fillCircle(pt.x, pt.y, 3.6);
        g.fillStyle(theme.fill, 1);
        g.fillCircle(pt.x, pt.y, 2.5);
      }
    }
  }

  private drawStaticMap(): void {
    const g = this.staticGraphics;
    const layout = this.layout;
    g.clear();

    // Outer backing panel
    g.fillStyle(ARENA_COLORS.minimapBg, ARENA_COLORS.minimapBgAlpha);
    g.fillRoundedRect(layout.x, layout.y, layout.width, layout.height, 6);

    // Arena floor inner area
    const worldBox = worldRectToMinimapRect(layout, {
      x: 0,
      y: 0,
      w: this.arena.widthPx,
      h: this.arena.heightPx,
    });
    g.fillStyle(ARENA_COLORS.minimapWall, 1);
    g.fillRect(worldBox.x, worldBox.y, worldBox.w, worldBox.h);

    // Central plaza
    const plazaRect = worldRectToMinimapRect(layout, this.arena.plaza.pxRect);
    g.fillStyle(ARENA_COLORS.minimapPlaza, 0.95);
    g.fillRect(plazaRect.x, plazaRect.y, plazaRect.w, plazaRect.h);

    // Conveyor belt
    const beltRect = worldRectToMinimapRect(layout, this.arena.belt.pxRect);
    g.fillStyle(ARENA_COLORS.minimapBelt, 0.9);
    g.fillRect(beltRect.x, beltRect.y, beltRect.w, Math.max(2, beltRect.h));

    // Six bases
    for (const base of this.arena.bases) {
      const active = this.activeBases.get(base.index) ?? true;
      const theme = getBaseColorTheme(base.index);
      const outer = worldRectToMinimapRect(layout, base.pxRect);
      const interior = worldRectToMinimapRect(layout, base.interiorPxRect);
      const door = worldRectToMinimapRect(layout, base.door.pxRect);

      g.fillStyle(ARENA_COLORS.minimapWall, 1);
      g.fillRect(outer.x, outer.y, outer.w, outer.h);

      g.fillStyle(active ? theme.fill : ARENA_COLORS.minimapInactiveBase, active ? 0.85 : 0.75);
      g.fillRect(interior.x, interior.y, interior.w, interior.h);

      if (active) {
        g.fillStyle(theme.rim, 0.95);
        g.fillRect(door.x, door.y, Math.max(2, door.w), Math.max(2, door.h));
      }
    }

    // Crisp outer border
    g.lineStyle(1.5, ARENA_COLORS.minimapBorder, 0.95);
    g.strokeRoundedRect(layout.x, layout.y, layout.width, layout.height, 6);
  }

  public destroy(): void {
    this.staticGraphics.destroy();
    this.dynamicGraphics.destroy();
  }
}
