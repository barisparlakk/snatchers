import * as Phaser from "phaser";
import { CONVEYOR_RIDE_DURATION_MS } from "shared";
import { ARENA_COLORS } from "./palette";
import { RENDER_DEPTH, type ArenaBelt } from "./types";

export const BELT_CHEVRON_SPACING_PX = 48;

export function getBeltSpeedPxPerSec(belt: ArenaBelt): number {
  return belt.lengthPx / (CONVEYOR_RIDE_DURATION_MS / 1000);
}

/**
 * Computes world X positions for moving left->right belt chevrons inside belt.pxRect.
 */
export function computeBeltChevronPositions(
  belt: ArenaBelt,
  elapsedSec: number,
  spacingPx: number = BELT_CHEVRON_SPACING_PX,
): number[] {
  const speed = getBeltSpeedPxPerSec(belt);
  const minX = belt.pxRect.x + 14;
  const maxX = belt.pxRect.x + belt.pxRect.w - 14;
  const span = maxX - minX;
  if (span <= 0 || spacingPx <= 0) {
    return [];
  }

  const offset = (((elapsedSec * speed) % spacingPx) + spacingPx) % spacingPx;
  const positions: number[] = [];
  for (let x = minX + offset; x <= maxX; x += spacingPx) {
    positions.push(x);
  }
  return positions;
}

/**
 * Renders animated left-to-right conveyor motion over the tilemap belt layer,
 * plus crisp entry/exit hopper caps at startPx and endPx.
 */
export class BeltRenderer {
  private readonly belt: ArenaBelt;
  private readonly staticGraphics: Phaser.GameObjects.Graphics;
  private readonly dynamicGraphics: Phaser.GameObjects.Graphics;
  private elapsedSec = 0;

  constructor(scene: Phaser.Scene, belt: ArenaBelt) {
    this.belt = belt;

    this.staticGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.BELT_ANIM);
    this.dynamicGraphics = scene.add.graphics().setDepth(RENDER_DEPTH.BELT_ANIM + 0.1);

    this.drawStaticFrame();
    this.drawDynamicChevrons();
  }

  public getGameObjects(): Phaser.GameObjects.GameObject[] {
    return [this.staticGraphics, this.dynamicGraphics];
  }

  public update(deltaMs: number): void {
    this.elapsedSec += Math.max(0, deltaMs) / 1000;
    this.drawDynamicChevrons();
  }

  private drawStaticFrame(): void {
    const { pxRect, startPx, endPx } = this.belt;
    const g = this.staticGraphics;
    g.clear();

    // Subtle dark metallic trim rails along top and bottom of belt
    g.lineStyle(2, ARENA_COLORS.beltRoller, 0.85);
    g.strokeRect(pxRect.x + 1, pxRect.y + 1, pxRect.w - 2, pxRect.h - 2);

    // Center guide seam
    const centerY = pxRect.y + pxRect.h / 2;
    g.lineStyle(1, ARENA_COLORS.beltChevron, 0.22);
    g.lineBetween(pxRect.x + 14, centerY, pxRect.x + pxRect.w - 14, centerY);

    // Entry hopper cap (left) & exit chute cap (right)
    const capW = 14;
    const capH = pxRect.h + 4;
    const capY = pxRect.y - 2;

    g.fillStyle(ARENA_COLORS.beltCapFill, 0.95);
    g.lineStyle(2, ARENA_COLORS.beltCapTrim, 0.85);

    // Entry cap near startPx
    const leftX = Math.min(pxRect.x, startPx.x - capW);
    g.fillRoundedRect(leftX, capY, capW, capH, 3);
    g.strokeRoundedRect(leftX, capY, capW, capH, 3);

    // Exit cap near endPx
    const rightX = Math.max(pxRect.x + pxRect.w - capW, endPx.x);
    g.fillRoundedRect(rightX, capY, capW, capH, 3);
    g.strokeRoundedRect(rightX, capY, capW, capH, 3);
  }

  private drawDynamicChevrons(): void {
    const g = this.dynamicGraphics;
    g.clear();

    const { pxRect } = this.belt;
    const centerY = pxRect.y + pxRect.h / 2;
    const chevronHalfH = Math.floor(pxRect.h * 0.28);
    const chevronTipDx = 8;

    const positions = computeBeltChevronPositions(this.belt, this.elapsedSec);

    // Subtle moving roller seams
    g.lineStyle(1, ARENA_COLORS.beltRoller, 0.45);
    for (const x of positions) {
      const seamX = x - BELT_CHEVRON_SPACING_PX * 0.5;
      if (seamX > pxRect.x + 14 && seamX < pxRect.x + pxRect.w - 14) {
        g.lineBetween(seamX, pxRect.y + 4, seamX, pxRect.y + pxRect.h - 4);
      }
    }

    // Crisp amber-yellow directional chevrons (left -> right)
    g.lineStyle(2.5, ARENA_COLORS.beltChevron, 0.58);
    for (const x of positions) {
      g.beginPath();
      g.moveTo(x - chevronTipDx, centerY - chevronHalfH);
      g.lineTo(x, centerY);
      g.lineTo(x - chevronTipDx, centerY + chevronHalfH);
      g.strokePath();
    }
  }

  public destroy(): void {
    this.staticGraphics.destroy();
    this.dynamicGraphics.destroy();
  }
}
