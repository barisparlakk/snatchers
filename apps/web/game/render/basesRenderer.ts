import * as Phaser from "phaser";
import {
  DOOR_LOCK_DURATION_MS,
  LOCK_COUNTDOWN_THRESHOLD_MS,
  TILE_SIZE_PX,
} from "shared";
import { ARENA_COLORS, RENDER_FONT_FAMILY, getBaseColorTheme } from "./palette";
import {
  RENDER_DEPTH,
  type ArenaBase,
  type BaseRenderState,
} from "./types";

interface LockLabelEntry {
  text: Phaser.GameObjects.Text;
}

/**
 * Renders per-base territory accents, base deposit threshold lines, bank kiosk plates,
 * 6 pedestals per base, inactive base greying, and door lock timer rings.
 */
export class BasesRenderer {
  private readonly bases: readonly ArenaBase[];
  private readonly territoryGraphics: Phaser.GameObjects.Graphics;
  private readonly pedestalGraphics: Phaser.GameObjects.Graphics;
  private readonly lockGraphics: Phaser.GameObjects.Graphics;
  private readonly lockLabels = new Map<number, LockLabelEntry>();
  private readonly kioskLabels: Phaser.GameObjects.Text[] = [];
  private readonly baseStates = new Map<number, BaseRenderState>();
  private dirty = true;

  constructor(scene: Phaser.Scene, bases: readonly ArenaBase[]) {
    this.bases = bases;

    this.territoryGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.BASE_OVERLAY);
    this.pedestalGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.PEDESTALS);
    this.lockGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.DOOR_LOCK);

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

    for (const base of this.bases) {
      // Default all bases to active until room state overrides
      this.baseStates.set(base.index, { baseIndex: base.index, active: true });

      const kioskLabel = scene.add
        .text(base.kiosk.x, base.kiosk.y, "BANK", {
          fontFamily: RENDER_FONT_FAMILY,
          fontSize: "9px",
          fontStyle: "700",
          color: "#E2E8F0",
          resolution: dpr,
        })
        .setOrigin(0.5)
        .setDepth(RENDER_DEPTH.PEDESTALS + 0.2);
      this.kioskLabels.push(kioskLabel);

      const doorCx = base.door.pxRect.x + base.door.pxRect.w / 2;
      const doorCy = base.door.pxRect.y + base.door.pxRect.h / 2;
      const lockText = scene.add
        .text(doorCx, doorCy, "", {
          fontFamily: RENDER_FONT_FAMILY,
          fontSize: "11px",
          fontStyle: "700",
          color: "#F8FAFC",
          stroke: "#0F172A",
          strokeThickness: 3,
          resolution: dpr,
        })
        .setOrigin(0.5)
        .setDepth(RENDER_DEPTH.DOOR_LOCK + 0.2)
        .setVisible(false);
      this.lockLabels.set(base.index, { text: lockText });
    }

    this.redraw();
  }

  public getGameObjects(): Phaser.GameObjects.GameObject[] {
    const objects: Phaser.GameObjects.GameObject[] = [
      this.territoryGraphics,
      this.pedestalGraphics,
      this.lockGraphics,
      ...this.kioskLabels,
    ];
    for (const entry of this.lockLabels.values()) {
      objects.push(entry.text);
    }
    return objects;
  }

  public setBaseStates(states: readonly BaseRenderState[]): void {
    const incoming = new Map<number, BaseRenderState>();
    for (const st of states) {
      incoming.set(st.baseIndex, st);
    }
    for (const base of this.bases) {
      this.baseStates.set(
        base.index,
        incoming.get(base.index) ?? { baseIndex: base.index, active: false },
      );
    }
    this.dirty = true;
    this.redraw();
  }

  public update(): void {
    if (this.dirty) {
      this.redraw();
    }
  }

  private redraw(): void {
    this.dirty = false;
    this.territoryGraphics.clear();
    this.pedestalGraphics.clear();
    this.lockGraphics.clear();

    for (const base of this.bases) {
      const state = this.baseStates.get(base.index) ?? { baseIndex: base.index, active: true };
      const theme = getBaseColorTheme(base.index);
      const isActive = state.active;

      this.drawBaseTerritory(base, theme.fill, theme.rim, isActive);
      this.drawBaseLine(base, theme.fill, theme.rim, isActive);
      this.drawKiosk(base, theme.fill, isActive);
      this.drawPedestals(base, theme.fill, theme.rim, state);
      this.drawDoorLock(base, state);
    }
  }

  private drawBaseTerritory(
    base: ArenaBase,
    accent: number,
    rim: number,
    active: boolean,
  ): void {
    const g = this.territoryGraphics;
    const { x, y, w, h } = base.interiorPxRect;

    if (active) {
      // Soft crew-tinted floor wash so each vault is unmistakably color-coded
      g.fillStyle(accent, 0.14);
      g.fillRect(x, y, w, h);

      // Crisp inner perimeter border + corner brackets
      g.lineStyle(2, accent, 0.6);
      g.strokeRect(x + 2, y + 2, w - 4, h - 4);

      const bracket = 12;
      g.lineStyle(2.5, rim, 0.78);
      // Top-left
      g.lineBetween(x + 2, y + 2, x + 2 + bracket, y + 2);
      g.lineBetween(x + 2, y + 2, x + 2, y + 2 + bracket);
      // Top-right
      g.lineBetween(x + w - 2, y + 2, x + w - 2 - bracket, y + 2);
      g.lineBetween(x + w - 2, y + 2, x + w - 2, y + 2 + bracket);
      // Bottom-left
      g.lineBetween(x + 2, y + h - 2, x + 2 + bracket, y + h - 2);
      g.lineBetween(x + 2, y + h - 2, x + 2, y + h - 2 - bracket);
      // Bottom-right
      g.lineBetween(x + w - 2, y + h - 2, x + w - 2 - bracket, y + h - 2);
      g.lineBetween(x + w - 2, y + h - 2, x + w - 2, y + h - 2 - bracket);
    } else {
      // Empty seat base: greyed out and clearly closed off (GAME_DESIGN §3)
      g.fillStyle(ARENA_COLORS.inactiveBaseFill, ARENA_COLORS.inactiveBaseAlpha);
      g.fillRect(x, y, w, h);
      g.lineStyle(2, 0x475569, 0.7);
      g.strokeRect(x + 1, y + 1, w - 2, h - 2);

      // Diagonal hatch across inactive base
      g.lineStyle(1, 0x64748b, 0.25);
      for (let d = -h; d < w; d += 24) {
        const x1 = Math.max(x, x + d);
        const y1 = Math.max(y, y - d);
        const x2 = Math.min(x + w, x + d + h);
        const y2 = Math.min(y + h, y + h - Math.max(0, x + d + h - (x + w)));
        if (x2 > x1 && y2 > y1) {
          g.lineBetween(x1, y1, x2, y2);
        }
      }
    }
  }

  private drawBaseLine(
    base: ArenaBase,
    accent: number,
    rim: number,
    active: boolean,
  ): void {
    const g = this.territoryGraphics;
    const { x1, y1, x2 } = base.door.line;
    const width = x2 - x1;

    if (!active) {
      g.fillStyle(0x334155, 0.88);
      g.fillRect(x1, y1 - 4, width, 8);
      g.lineStyle(1.5, 0x64748b, 0.8);
      g.strokeRect(x1, y1 - 4, width, 8);
      return;
    }

    // Threshold deposit strip right along door.line
    g.fillStyle(accent, 0.85);
    g.fillRect(x1 + 1, y1 - 3, width - 2, 6);
    g.lineStyle(1.5, rim, 0.9);
    g.lineBetween(x1 + 2, y1, x2 - 2, y1);

    // Subtle inward-pointing chevron showing deposit crossing direction
    const midX = (x1 + x2) / 2;
    const ny = base.door.inwardNormal.y;
    const tipY = y1 + ny * 9;
    const baseY = y1 + ny * 4;
    g.fillStyle(rim, 0.85);
    g.fillTriangle(midX, tipY, midX - 5, baseY, midX + 5, baseY);
  }

  private drawKiosk(base: ArenaBase, accent: number, active: boolean): void {
    const g = this.pedestalGraphics;
    const { x, y } = base.kiosk;
    const w = 36;
    const h = 16;

    g.fillStyle(ARENA_COLORS.kioskFill, active ? 0.92 : 0.45);
    g.fillRoundedRect(x - w / 2, y - h / 2, w, h, 4);
    g.lineStyle(1.5, active ? accent : 0x475569, active ? 0.95 : 0.6);
    g.strokeRoundedRect(x - w / 2, y - h / 2, w, h, 4);

    const label = this.kioskLabels[base.index];
    if (label) {
      label.setAlpha(active ? 0.95 : 0.35);
    }
  }

  private drawPedestals(
    base: ArenaBase,
    accent: number,
    rim: number,
    state: BaseRenderState,
  ): void {
    const g = this.pedestalGraphics;
    const occupied = new Set(state.occupiedPedestals ?? []);
    const insured = new Set(state.insuredPedestals ?? []);
    const outerR = Math.floor(TILE_SIZE_PX * 0.42);
    const innerR = Math.floor(TILE_SIZE_PX * 0.25);

    for (const pedestal of base.pedestals) {
      const { x, y } = pedestal.px;
      const isOccupied = occupied.has(pedestal.index);
      const isInsured = insured.has(pedestal.index);

      if (!state.active) {
        g.fillStyle(ARENA_COLORS.pedestalCore, 0.45);
        g.fillCircle(x, y, outerR);
        g.lineStyle(1.5, 0x475569, 0.5);
        g.strokeCircle(x, y, outerR);
        continue;
      }

      // Grounded dark socket ring over the TMJ prop tile
      g.fillStyle(ARENA_COLORS.pedestalCore, 0.72);
      g.fillCircle(x, y, outerR);

      // Crew-colored rim
      g.lineStyle(isOccupied ? 2.5 : 2, isOccupied ? rim : accent, isOccupied ? 1 : 0.88);
      g.strokeCircle(x, y, outerR);

      // Inner mounting pad
      g.fillStyle(accent, isOccupied ? 0.42 : 0.22);
      g.fillCircle(x, y, innerR);

      // Insurance shield ring if insured
      if (isInsured) {
        g.lineStyle(2, ARENA_COLORS.pedestalInsured, 0.95);
        g.strokeCircle(x, y, outerR + 3);
      }
    }
  }

  private drawDoorLock(base: ArenaBase, state: BaseRenderState): void {
    const entry = this.lockLabels.get(base.index);
    const remainingMs = state.lockRemainingMs ?? 0;

    if (!state.active || remainingMs <= 0) {
      entry?.text.setVisible(false);
      return;
    }

    const durationMs = Math.max(1, state.lockDurationMs ?? DOOR_LOCK_DURATION_MS);
    const progress = Phaser.Math.Clamp(remainingMs / durationMs, 0, 1);
    const urgent = remainingMs <= LOCK_COUNTDOWN_THRESHOLD_MS;

    const cx = base.door.pxRect.x + base.door.pxRect.w / 2;
    const cy = base.door.pxRect.y + base.door.pxRect.h / 2;
    const radius = 14;

    const g = this.lockGraphics;
    g.fillStyle(ARENA_COLORS.lockRingTrack, 0.85);
    g.fillCircle(cx, cy, radius);

    // Track ring
    g.lineStyle(3, 0x334155, 0.9);
    g.strokeCircle(cx, cy, radius - 2);

    // Active countdown arc starting at 12 o'clock
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + Math.PI * 2 * progress;
    g.lineStyle(3, urgent ? ARENA_COLORS.lockRingUrgent : ARENA_COLORS.lockRingFill, 1);
    g.beginPath();
    g.arc(cx, cy, radius - 2, startAngle, endAngle, false);
    g.strokePath();

    if (entry) {
      if (urgent) {
        entry.text.setText(`${Math.ceil(remainingMs / 1000)}`);
        entry.text.setVisible(true);
      } else {
        entry.text.setVisible(false);
      }
    }
  }

  public destroy(): void {
    this.territoryGraphics.destroy();
    this.pedestalGraphics.destroy();
    this.lockGraphics.destroy();
    for (const label of this.kioskLabels) {
      label.destroy();
    }
    for (const entry of this.lockLabels.values()) {
      entry.text.destroy();
    }
    this.lockLabels.clear();
  }
}
