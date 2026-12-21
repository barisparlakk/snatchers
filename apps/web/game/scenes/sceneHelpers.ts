import type * as Phaser from "phaser";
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

export { SCENE_KEYS };
