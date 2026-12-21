export type ReducedMotionPreference = "system" | "on" | "off";

export type BotDifficulty = "easy" | "normal" | "hard";

export interface GameSettings {
  readonly master: number;
  readonly music: number;
  readonly sfx: number;
  readonly muted: boolean;
  readonly reducedMotion: ReducedMotionPreference;
  readonly botDifficulty: BotDifficulty;
}

export type GameSettingsPatch = Partial<GameSettings>;

export interface StoredSettingsEnvelope {
  readonly version: number;
  readonly settings: GameSettings;
}
