import type { FxBus, WorldPointPx } from "../fx/events";
import { settingsStore, type SettingsStore } from "../settings/store";
import { AudioEngine, type AudioEngineOptions } from "./engine";
import { NightShiftMusic } from "./music";
import { SfxController } from "./sfx";

export {
  AudioEngine,
  DEFAULT_SPATIAL_MAX_DISTANCE_PX,
  MAX_AUDIO_VOICES,
  MIN_SOUND_INTERVAL_MS,
  applyPitchVariation,
  computeSpatialMix,
  type AudioBusName,
  type AudioEngineOptions,
  type SpatialAudioParams,
  type SpatialMixResult,
  type VoiceHandle,
  type VoiceRequest,
} from "./engine";
export { NightShiftMusic } from "./music";
export { SfxController } from "./sfx";

export interface GameAudioController {
  readonly engine: AudioEngine;
  readonly sfx: SfxController;
  readonly music: NightShiftMusic;
  /** Creates or resumes the AudioContext. Call it only inside a user gesture. */
  readonly unlock: () => boolean;
  /**
   * Starts the music, or queues it for the player's first gesture when audio is still
   * locked. Returns whether it is playing now.
   */
  readonly startMusic: () => boolean;
  readonly stopMusic: () => void;
  readonly setLocalSeat: (seat: number | null) => void;
  /** Where the player hears from: the local player's world position, or undefined. */
  readonly setListenerPosition: (posPx: WorldPointPx | undefined) => void;
  readonly dispose: () => void;
}

/** Wires engine, sound effects and music to one bus and to the player's settings. */
export function createGameAudioController(
  bus: FxBus,
  store: SettingsStore = settingsStore,
  engineOptions?: AudioEngineOptions,
): GameAudioController {
  const engine = new AudioEngine(engineOptions);
  const sfx = new SfxController(engine);
  const music = new NightShiftMusic(engine);
  let musicWanted = false;

  const applySettings = () => {
    const settings = store.getSnapshot();
    engine.applySettings(settings);
    sfx.handleSettingsChange(settings);
  };
  applySettings();
  engine.bindLifecycleListeners();

  const cleanups = [
    store.subscribe(applySettings),
    engine.onUnlock(() => {
      if (musicWanted) music.start();
    }),
    sfx.attachBus(bus),
    music.attachBus(bus),
  ];

  return {
    engine,
    sfx,
    music,
    unlock: () => engine.unlock() !== null,
    startMusic: () => {
      musicWanted = true;
      return music.start();
    },
    stopMusic: () => {
      musicWanted = false;
      music.stop();
    },
    setLocalSeat: (seat) => sfx.setLocalSeat(seat),
    setListenerPosition: (posPx) => engine.setListenerPosition(posPx),
    dispose: () => {
      for (const cleanup of cleanups) cleanup();
      music.dispose();
      sfx.dispose();
      engine.dispose();
    },
  };
}
