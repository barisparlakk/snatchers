import type * as Phaser from "phaser";
import { DEPOT_COLORS, RENDER_FONT_FAMILY, TYPE_SCALE } from "../render/palette";

export const MIN_TOUCH_TARGET_PX = 44;

export type DepotButtonVariant = "primary" | "secondary";

export interface DepotButtonOptions {
  label: string;
  x: number;
  y: number;
  width: number;
  height?: number;
  variant?: DepotButtonVariant;
  focused?: boolean;
  onActivate: () => void;
}

export interface DepotButtonHandle {
  readonly container: Phaser.GameObjects.Container;
  setFocused: (focused: boolean) => void;
  setLayout: (x: number, y: number, width: number, height?: number) => void;
  destroy: () => void;
}

/**
 * Flat depot action button with >= 44px touch target and visible sodium focus ring.
 * Primary variant: sodium fill (#FFB23F) + ink text (#17162B) — 9.9:1 WCAG AAA.
 * Secondary variant: panel fill (#211F3A) + chalk text (#ECE8F7) — 13.2:1 WCAG AAA.
 */
export function createDepotButton(
  scene: Phaser.Scene,
  opts: DepotButtonOptions,
): DepotButtonHandle {
  const variant: DepotButtonVariant = opts.variant ?? "primary";
  let width = Math.max(MIN_TOUCH_TARGET_PX, Math.round(opts.width));
  let height = Math.max(MIN_TOUCH_TARGET_PX, Math.round(opts.height ?? 48));
  let focused = Boolean(opts.focused);
  let hovered = false;
  let pressed = false;

  const container = scene.add.container(opts.x, opts.y);
  const gfx = scene.add.graphics();
  const label = scene.add
    .text(0, 0, opts.label, {
      fontFamily: RENDER_FONT_FAMILY,
      fontSize: `${TYPE_SCALE.body}px`,
      fontStyle: "700",
      color: variant === "primary" ? DEPOT_COLORS.inkHex : DEPOT_COLORS.chalkHex,
      align: "center",
    })
    .setOrigin(0.5);

  const hitZone = scene.add.zone(0, 0, width, height).setOrigin(0.5);
  hitZone.setInteractive({ useHandCursor: true });

  container.add([gfx, label, hitZone]);

  const redraw = () => {
    const hw = width / 2;
    const hh = height / 2;
    const yOffset = pressed ? 1 : 0;

    gfx.clear();

    // Keyboard focus ring mirrors --focus-ring: 3px ink gap + 2px sodium outer ring
    if (focused) {
      gfx.lineStyle(3, DEPOT_COLORS.ink, 1);
      gfx.strokeRoundedRect(-hw - 3, -hh - 3 + yOffset, width + 6, height + 6, 6);
      gfx.lineStyle(2, DEPOT_COLORS.sodium, 1);
      gfx.strokeRoundedRect(-hw - 5, -hh - 5 + yOffset, width + 10, height + 10, 8);
    }

    if (variant === "primary") {
      gfx.fillStyle(DEPOT_COLORS.sodium, 1);
      gfx.fillRoundedRect(-hw, -hh + yOffset, width, height, 4);
      if (hovered || pressed) {
        gfx.lineStyle(2, DEPOT_COLORS.chalk, 1);
        gfx.strokeRoundedRect(-hw + 1, -hh + 1 + yOffset, width - 2, height - 2, 3);
      }
    } else {
      gfx.fillStyle(hovered ? DEPOT_COLORS.asphalt : DEPOT_COLORS.panel, 1);
      gfx.fillRoundedRect(-hw, -hh + yOffset, width, height, 4);
      gfx.lineStyle(2, hovered ? DEPOT_COLORS.chalkMuted : DEPOT_COLORS.yardLine, 1);
      gfx.strokeRoundedRect(-hw, -hh + yOffset, width, height, 4);
    }

    label.setPosition(0, yOffset);
  };

  hitZone.on("pointerover", () => {
    hovered = true;
    redraw();
  });

  hitZone.on("pointerout", () => {
    hovered = false;
    pressed = false;
    redraw();
  });

  hitZone.on("pointerdown", () => {
    pressed = true;
    redraw();
  });

  hitZone.on("pointerup", () => {
    if (!pressed) return;
    pressed = false;
    redraw();
    opts.onActivate();
  });

  redraw();

  return {
    container,
    setFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      redraw();
    },
    setLayout(x: number, y: number, nextWidth: number, nextHeight?: number) {
      width = Math.max(MIN_TOUCH_TARGET_PX, Math.round(nextWidth));
      if (nextHeight !== undefined) {
        height = Math.max(MIN_TOUCH_TARGET_PX, Math.round(nextHeight));
      }
      container.setPosition(x, y);
      hitZone.setSize(width, height);
      hitZone.removeInteractive();
      hitZone.setInteractive({ useHandCursor: true });
      redraw();
    },
    destroy() {
      hitZone.removeAllListeners();
      container.destroy(true);
    },
  };
}
