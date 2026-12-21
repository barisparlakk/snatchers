import * as Phaser from "phaser";
import { REGISTRY_KEYS, SCENE_KEYS, type SceneKey } from "../types";

export function readRoomId(scene: Phaser.Scene): string {
  const value = scene.registry.get(REGISTRY_KEYS.roomId);
  return typeof value === "string" && value.length > 0 ? value : "unknown";
}

export function notifySceneActive(scene: Phaser.Scene, key: SceneKey): void {
  const callback = scene.registry.get(REGISTRY_KEYS.onSceneChange);
  if (typeof callback === "function") {
    (callback as (active: SceneKey) => void)(key);
  }
}

export interface PlaceholderLayout {
  badge: Phaser.GameObjects.Text;
  title: Phaser.GameObjects.Text;
  subtitle: Phaser.GameObjects.Text;
  hint: Phaser.GameObjects.Text;
  frame: Phaser.GameObjects.Graphics;
}

export function createPlaceholderLayout(
  scene: Phaser.Scene,
  options: {
    sceneName: SceneKey;
    backgroundColor: number;
    accentColor: string;
    subtitle: string;
    hint: string;
  },
): {
  layout: PlaceholderLayout;
  relayout: (width: number, height: number) => void;
} {
  scene.cameras.main.setBackgroundColor(options.backgroundColor);

  const frame = scene.add.graphics();

  const badge = scene.add
    .text(0, 0, `SNATCHERS · ${options.sceneName.toUpperCase()}`, {
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: "13px",
      color: options.accentColor,
      letterSpacing: 2,
    })
    .setOrigin(0.5);

  const title = scene.add
    .text(0, 0, options.sceneName, {
      fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      fontSize: "48px",
      fontStyle: "700",
      color: "#f8fafc",
    })
    .setOrigin(0.5);

  const subtitle = scene.add
    .text(0, 0, options.subtitle, {
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize: "16px",
      color: "#cbd5e1",
      align: "center",
    })
    .setOrigin(0.5);

  const hint = scene.add
    .text(0, 0, options.hint, {
      fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      fontSize: "15px",
      color: options.accentColor,
      align: "center",
    })
    .setOrigin(0.5);

  const relayout = (width: number, height: number) => {
    const cx = width / 2;
    const cy = height / 2;
    const pad = Math.min(28, Math.max(12, Math.floor(Math.min(width, height) * 0.04)));

    frame.clear();
    frame.lineStyle(2, Phaser.Display.Color.HexStringToColor(options.accentColor).color, 0.35);
    frame.strokeRect(pad, pad, Math.max(0, width - pad * 2), Math.max(0, height - pad * 2));

    const maxWrap = Math.max(220, width - pad * 4);
    subtitle.setWordWrapWidth(maxWrap, true);
    hint.setWordWrapWidth(maxWrap, true);

    badge.setPosition(cx, cy - 82);
    title.setPosition(cx, cy - 34);
    subtitle.setPosition(cx, cy + 28);
    hint.setPosition(cx, cy + 84);
  };

  relayout(scene.scale.width, scene.scale.height);

  const onResize = (gameSize: Phaser.Structs.Size) => {
    relayout(gameSize.width, gameSize.height);
  };

  scene.scale.on(Phaser.Scale.Events.RESIZE, onResize);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    scene.scale.off(Phaser.Scale.Events.RESIZE, onResize);
  });

  return {
    layout: { badge, title, subtitle, hint, frame },
    relayout,
  };
}

export { SCENE_KEYS };
