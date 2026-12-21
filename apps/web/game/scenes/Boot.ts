import * as Phaser from "phaser";
import {
  DEPOT_COLORS,
  DISPLAY_FONT_FAMILY,
  RENDER_FONT_FAMILY,
  TYPE_SCALE,
} from "../render/palette";
import { SCENE_KEYS } from "../types";
import { prefersReducedMotion } from "../ui/motion";
import { notifySceneActive } from "./sceneHelpers";

const AUTO_ADVANCE_MS = 450;
const CHEVRON_SPACING_PX = 18;
const CHEVRON_SPEED_PX_PER_SEC = 64;

export class BootScene extends Phaser.Scene {
  private advanceTimer?: Phaser.Time.TimerEvent;
  private wordmark?: Phaser.GameObjects.Text;
  private statusText?: Phaser.GameObjects.Text;
  private beltGraphics?: Phaser.GameObjects.Graphics;
  private loadProgress = 0;
  private elapsedMs = 0;
  private chevronOffset = 0;
  private reducedMotion = false;
  private devPreview = false;

  constructor() {
    super(SCENE_KEYS.Boot);
  }

  init(data?: { devPreview?: boolean }): void {
    this.devPreview = Boolean(data?.devPreview);
  }

  preload(): void {
    this.loadProgress = 0;

    this.load.on(Phaser.Loader.Events.PROGRESS, (value: number) => {
      this.loadProgress = value;
      this.drawBelt(this.scale.width, this.scale.height);
    });

    this.load.on(Phaser.Loader.Events.COMPLETE, () => {
      this.loadProgress = 1;
      this.drawBelt(this.scale.width, this.scale.height);
    });
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Boot);

    this.cameras.main.setBackgroundColor(DEPOT_COLORS.ink);
    this.reducedMotion = prefersReducedMotion();
    this.elapsedMs = 0;
    this.chevronOffset = 0;
    this.loadProgress = 1;

    this.wordmark = this.add
      .text(0, 0, "Snatchers", {
        fontFamily: DISPLAY_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.hero}px`,
        fontStyle: "800",
        color: DEPOT_COLORS.chalkHex,
      })
      .setOrigin(0.5);

    this.beltGraphics = this.add.graphics();

    this.statusText = this.add
      .text(0, 0, "Opening yard", {
        fontFamily: RENDER_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.small}px`,
        fontStyle: "400",
        color: DEPOT_COLORS.chalkMutedHex,
      })
      .setOrigin(0.5);

    this.relayout(this.scale.width, this.scale.height);

    const onResize = (gameSize: Phaser.Structs.Size) => {
      this.relayout(gameSize.width, gameSize.height);
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, onResize);

    const goToLobby = () => {
      if (!this.scene.isActive(SCENE_KEYS.Boot)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    this.input.once(Phaser.Input.Events.POINTER_DOWN, goToLobby);
    this.input.keyboard?.once("keydown-ENTER", goToLobby);
    this.input.keyboard?.once("keydown-SPACE", goToLobby);

    if (!this.devPreview) {
      this.advanceTimer = this.time.delayedCall(AUTO_ADVANCE_MS, goToLobby);
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
      this.input.off(Phaser.Input.Events.POINTER_DOWN, goToLobby);
      this.input.keyboard?.off("keydown-ENTER", goToLobby);
      this.input.keyboard?.off("keydown-SPACE", goToLobby);
      this.advanceTimer?.remove(false);
      this.advanceTimer = undefined;
      this.wordmark = undefined;
      this.statusText = undefined;
      this.beltGraphics = undefined;
    });
  }

  update(_time: number, delta: number): void {
    if (!this.beltGraphics) return;

    this.elapsedMs = Math.min(AUTO_ADVANCE_MS, this.elapsedMs + Math.max(0, delta));
    if (!this.reducedMotion) {
      this.chevronOffset =
        (this.chevronOffset + (CHEVRON_SPEED_PX_PER_SEC * Math.max(0, delta)) / 1000) %
        CHEVRON_SPACING_PX;
    }

    this.drawBelt(this.scale.width, this.scale.height);
  }

  private relayout(width: number, height: number): void {
    const cx = Math.floor(width / 2);
    const cy = Math.floor(height / 2);
    const compact = width < 520;

    if (this.wordmark) {
      this.wordmark.setFontSize(compact ? TYPE_SCALE.display : TYPE_SCALE.hero);
      this.wordmark.setPosition(cx, cy - 30);
    }

    if (this.statusText) {
      this.statusText.setPosition(cx, cy + 52);
    }

    this.drawBelt(width, height);
  }

  private getDisplayFillFraction(): number {
    if (this.devPreview) {
      return 0.68;
    }
    const base = Phaser.Math.Clamp(this.loadProgress, 0, 1);
    if (this.reducedMotion) {
      return base;
    }
    const sweep = 0.28 + 0.72 * Phaser.Math.Clamp(this.elapsedMs / AUTO_ADVANCE_MS, 0, 1);
    return Math.min(base, sweep);
  }

  private drawBelt(width: number, height: number): void {
    const gfx = this.beltGraphics;
    if (!gfx) return;

    const beltWidth = Math.min(340, Math.max(180, Math.floor(width - 64)));
    const beltHeight = 14;
    const rollerW = 6;
    const x = Math.floor(width / 2 - beltWidth / 2);
    const y = Math.floor(height / 2 + 16);

    gfx.clear();

    // Recessed belt track (asphalt + yard line frame)
    gfx.fillStyle(DEPOT_COLORS.asphalt, 1);
    gfx.fillRect(x, y, beltWidth, beltHeight);
    gfx.lineStyle(2, DEPOT_COLORS.yardLine, 1);
    gfx.strokeRect(x, y, beltWidth, beltHeight);

    // Sodium unloading strip fill
    const innerPad = 2;
    const innerX = x + innerPad;
    const innerY = y + innerPad;
    const innerH = beltHeight - innerPad * 2;
    const maxFillW = Math.max(0, beltWidth - innerPad * 2);
    const fillW = Math.round(maxFillW * this.getDisplayFillFraction());

    if (fillW > 0) {
      gfx.fillStyle(DEPOT_COLORS.sodium, 1);
      gfx.fillRect(innerX, innerY, fillW, innerH);

      // Belt chevron cleats clipped to the filled sodium length
      gfx.lineStyle(2, DEPOT_COLORS.ink, 0.35);
      const midY = innerY + innerH / 2;
      const halfChevronH = innerH / 2 - 1;
      const chevronReach = 4;
      const startX = innerX - CHEVRON_SPACING_PX + this.chevronOffset;
      const endX = innerX + fillW - 2;

      for (let cx = startX; cx < endX; cx += CHEVRON_SPACING_PX) {
        const tipX = cx + chevronReach;
        if (cx < innerX + 1 || tipX > endX) continue;
        gfx.beginPath();
        gfx.moveTo(cx, midY - halfChevronH);
        gfx.lineTo(tipX, midY);
        gfx.lineTo(cx, midY + halfChevronH);
        gfx.strokePath();
      }
    }

    // Conveyor roller end-caps
    gfx.fillStyle(DEPOT_COLORS.panel, 1);
    gfx.lineStyle(2, DEPOT_COLORS.yardLine, 1);
    gfx.fillRect(x - rollerW, y - 2, rollerW, beltHeight + 4);
    gfx.strokeRect(x - rollerW, y - 2, rollerW, beltHeight + 4);
    gfx.fillRect(x + beltWidth, y - 2, rollerW, beltHeight + 4);
    gfx.strokeRect(x + beltWidth, y - 2, rollerW, beltHeight + 4);
  }
}
