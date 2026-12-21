export const SCENE_KEYS = {
  Boot: "Boot",
  Lobby: "Lobby",
  Game: "Game",
  Results: "Results",
} as const;

export type SceneKey = (typeof SCENE_KEYS)[keyof typeof SCENE_KEYS];

export const REGISTRY_KEYS = {
  roomId: "roomId",
  onSceneChange: "onSceneChange",
} as const;

export interface GameMountOptions {
  roomId: string;
  onSceneChange?: (scene: SceneKey) => void;
  onPauseChange?: (paused: boolean) => void;
}

export interface GameHandle {
  destroy: () => void;
  getActiveScene: () => SceneKey | null;
  isPaused: () => boolean;
}
