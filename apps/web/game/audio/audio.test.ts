import { afterEach, describe, expect, it, vi } from "vitest";
import { createFxBus } from "../fx/events";
import { DEFAULT_SETTINGS, SettingsStore } from "../settings/store";
import {
  AudioEngine,
  MAX_AUDIO_VOICES,
  MIN_SOUND_INTERVAL_MS,
  applyPitchVariation,
  computeSpatialMix,
} from "./engine";
import { createGameAudioController } from "./index";
import { CHORDS, NightShiftMusic, STEPS_PER_BAR, composeBar } from "./music";
import { SfxController } from "./sfx";

function createMockAudioParam(initial = 0) {
  const param = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
  };
  return param;
}

function createFakeAudioContext() {
  let nowSec = 1.0;
  const oscillators: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
  const gains: Array<{ gain: ReturnType<typeof createMockAudioParam>; disconnect: ReturnType<typeof vi.fn> }> = [];

  const panners: Array<{ pan: ReturnType<typeof createMockAudioParam> }> = [];

  const ctx = {
    get currentTime() {
      return nowSec;
    },
    advanceTime(sec: number) {
      nowSec += sec;
    },
    sampleRate: 44100,
    state: "running" as AudioContextState,
    destination: { connect: vi.fn(), disconnect: vi.fn() },
    resume: vi.fn(async () => {
      ctx.state = "running";
    }),
    close: vi.fn(async () => {
      ctx.state = "closed";
    }),
    createGain: vi.fn(() => {
      const node = {
        gain: createMockAudioParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: createMockAudioParam(-3),
      knee: createMockAudioParam(6),
      ratio: createMockAudioParam(12),
      attack: createMockAudioParam(0.002),
      release: createMockAudioParam(0.1),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createStereoPanner: vi.fn(() => {
      const node = { pan: createMockAudioParam(0), connect: vi.fn(), disconnect: vi.fn() };
      panners.push(node);
      return node;
    }),
    createOscillator: vi.fn(() => {
      const osc = {
        type: "sine" as OscillatorType,
        frequency: createMockAudioParam(440),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: "lowpass" as BiquadFilterType,
      frequency: createMockAudioParam(1000),
      Q: createMockAudioParam(1),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn((_channels: number, length: number) => {
      const data = new Float32Array(length);
      return {
        getChannelData: () => data,
      };
    }),
    createBufferSource: vi.fn(() => ({
      buffer: null as AudioBuffer | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    })),
    oscillators,
    gains,
    panners,
  };

  return ctx;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AudioEngine throttle, voice cap, spatial mix, and SSR safety", () => {
  it("no-ops cleanly without AudioContext", () => {
    const engine = new AudioEngine({ createContext: () => null });
    expect(engine.unlock()).toBeNull();
    expect(engine.isUnlocked()).toBe(false);

    const bus = createFxBus();
    const sfx = new SfxController(engine);
    sfx.attachBus(bus);

    expect(() => {
      bus.emit({ type: "legendarySpawn", xPx: 500, yPx: 500, speciesName: "Glimp" });
      bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 100, y: 100 }, value: 200 });
      bus.emit({ type: "robberyEnded" });
      bus.emit({ type: "bell" });
    }).not.toThrow();

    sfx.dispose();
    engine.dispose();
  });

  it("enforces 40 ms per-sound throttle", () => {
    let clockMs = 1000;
    const engine = new AudioEngine({
      nowMs: () => clockMs,
      createContext: () => null,
    });

    const first = engine.acquireVoice({ soundKey: "incomeTick", priority: 10, durationMs: 100 });
    expect(first).not.toBeNull();

    clockMs += MIN_SOUND_INTERVAL_MS - 1;
    const throttled = engine.acquireVoice({ soundKey: "incomeTick", priority: 10, durationMs: 100 });
    expect(throttled).toBeNull();

    // Different sound key is NOT throttled by incomeTick
    const other = engine.acquireVoice({ soundKey: "buy", priority: 50, durationMs: 100 });
    expect(other).not.toBeNull();

    clockMs += 1; // Now 40 ms since first
    const allowed = engine.acquireVoice({ soundKey: "incomeTick", priority: 10, durationMs: 100 });
    expect(allowed).not.toBeNull();

    engine.dispose();
  });

  it("caps active voices at 16 and steals the lowest-priority oldest voice when full", () => {
    let clockMs = 0;
    const engine = new AudioEngine({
      maxVoices: MAX_AUDIO_VOICES,
      nowMs: () => clockMs,
      createContext: () => null,
    });

    const stopSpies: ReturnType<typeof vi.fn>[] = [];
    for (let i = 0; i < MAX_AUDIO_VOICES; i += 1) {
      clockMs += 10;
      const onStop = vi.fn();
      stopSpies.push(onStop);
      const voice = engine.acquireVoice({
        soundKey: `low-${i}`,
        priority: 10,
        durationMs: 5000,
        onStop,
      });
      expect(voice).not.toBeNull();
    }
    expect(engine.getActiveVoiceCount()).toBe(16);

    // Same or lower priority gets dropped
    const dropped = engine.acquireVoice({
      soundKey: "another-low",
      priority: 10,
      durationMs: 500,
    });
    expect(dropped).toBeNull();
    expect(engine.getActiveVoiceCount()).toBe(16);

    // Higher priority steals the oldest low-priority voice (index 0)
    const high = engine.acquireVoice({
      soundKey: "bell",
      priority: 100,
      durationMs: 1000,
    });
    expect(high).not.toBeNull();
    expect(stopSpies[0]).toHaveBeenCalledTimes(1);
    expect(stopSpies[1]).not.toHaveBeenCalled();
    expect(engine.getActiveVoiceCount()).toBe(16);

    engine.dispose();
  });

  it("computes stereo pan, distance falloff, and bounded pitch variation", () => {
    const center = computeSpatialMix({ x: 500, y: 500 }, { x: 500, y: 500 }, 1000);
    expect(center.pan).toBe(0);
    expect(center.gainScale).toBe(1);

    const farRight = computeSpatialMix({ x: 200, y: 500 }, { x: 1200, y: 500 }, 1000);
    expect(farRight.pan).toBeGreaterThan(0.5);
    expect(farRight.gainScale).toBeLessThan(0.3);

    const pitched = applyPitchVariation(1000, 0.05, () => 1);
    expect(pitched).toBeCloseTo(1050, 5);
  });
});

describe("SfxController robbery alarm stop guarantees", () => {
  function setupSfx() {
    const fakeCtx = createFakeAudioContext();
    const engine = new AudioEngine({
      createContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();
    const bus = createFxBus();
    const sfx = new SfxController(engine);
    const detach = sfx.attachBus(bus);
    return { fakeCtx, engine, bus, sfx, detach };
  }

  it("stops alarm on robberyEnded", () => {
    vi.useFakeTimers();
    const { bus, sfx, engine } = setupSfx();

    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 900, y: 500 }, value: 300 });
    expect(sfx.isAlarmActive()).toBe(true);

    vi.advanceTimersByTime(1500);
    expect(sfx.isAlarmActive()).toBe(true);

    bus.emit({ type: "robberyEnded" });
    expect(sfx.isAlarmActive()).toBe(false);

    sfx.dispose();
    engine.dispose();
  });

  it("stops alarm on bell", () => {
    vi.useFakeTimers();
    const { bus, sfx, engine } = setupSfx();

    bus.emit({ type: "robbed", thiefSeat: 2, thiefPosPx: { x: 400, y: 500 }, value: 450 });
    expect(sfx.isAlarmActive()).toBe(true);

    bus.emit({ type: "bell" });
    expect(sfx.isAlarmActive()).toBe(false);

    sfx.dispose();
    engine.dispose();
  });

  it("stops alarm on mute", () => {
    vi.useFakeTimers();
    const { bus, sfx, engine } = setupSfx();

    bus.emit({ type: "robbed", thiefSeat: 3, thiefPosPx: { x: 800, y: 400 }, value: 500 });
    expect(sfx.isAlarmActive()).toBe(true);

    const mutedSettings = { ...DEFAULT_SETTINGS, muted: true };
    engine.applySettings(mutedSettings);
    sfx.handleSettingsChange(mutedSettings);
    expect(sfx.isAlarmActive()).toBe(false);

    // New robbery while muted must not start alarm
    bus.emit({ type: "robbed", thiefSeat: 3, thiefPosPx: { x: 800, y: 400 }, value: 500 });
    expect(sfx.isAlarmActive()).toBe(false);

    sfx.dispose();
    engine.dispose();
  });

  it("stops alarm on unmount / detach and dispose", () => {
    vi.useFakeTimers();
    const { bus, sfx, engine, detach } = setupSfx();

    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 900, y: 500 }, value: 250 });
    expect(sfx.isAlarmActive()).toBe(true);

    detach();
    expect(sfx.isAlarmActive()).toBe(false);

    // Re-attach and verify dispose also stops alarm
    sfx.attachBus(bus);
    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 900, y: 500 }, value: 250 });
    expect(sfx.isAlarmActive()).toBe(true);

    sfx.dispose();
    expect(sfx.isAlarmActive()).toBe(false);

    engine.dispose();
  });
});

describe("SfxController positions and seats", () => {
  function setup() {
    vi.useFakeTimers();
    const fakeCtx = createFakeAudioContext();
    const engine = new AudioEngine({ createContext: () => fakeCtx as unknown as AudioContext });
    engine.unlock();
    engine.setListenerPosition({ x: 500, y: 500 });
    const bus = createFxBus();
    const sfx = new SfxController(engine);
    sfx.attachBus(bus);
    return { fakeCtx, engine, bus, sfx };
  }

  it("follows the thief with the running alarm and never stacks a second one", () => {
    const { fakeCtx, bus, engine, sfx } = setup();
    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 900, y: 500 }, value: 300 });
    expect(fakeCtx.panners.at(-1)?.pan.value).toBeGreaterThan(0);

    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 100, y: 500 }, value: 300 });
    expect(fakeCtx.oscillators).toHaveLength(1);
    vi.advanceTimersByTime(740);
    expect(fakeCtx.oscillators).toHaveLength(2);
    expect(fakeCtx.panners.at(-1)?.pan.value).toBeLessThan(0);

    sfx.dispose();
    vi.advanceTimersByTime(5000);
    expect(fakeCtx.oscillators).toHaveLength(2);
    engine.dispose();
  });

  it("keeps the player's own alarm at full level however far the thief gets", () => {
    const { fakeCtx, bus, engine } = setup();
    const before = fakeCtx.gains.length;
    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 9000, y: 500 }, value: 300 });
    // The voice output is the first gain created for a sound
    expect(fakeCtx.gains[before].gain.value).toBe(1);
    engine.dispose();
  });

  it("plays income only for the local seat once it is known", () => {
    const { fakeCtx, bus, engine, sfx } = setup();
    sfx.setLocalSeat(2);
    bus.emit({ type: "incomeTick", seat: 4, amount: 20 });
    expect(fakeCtx.oscillators).toHaveLength(0);
    bus.emit({ type: "incomeTick", seat: 2, amount: 20 });
    expect(fakeCtx.oscillators).toHaveLength(1);
    engine.dispose();
  });
});

describe("createGameAudioController", () => {
  function setup() {
    vi.useFakeTimers();
    const fakeCtx = createFakeAudioContext();
    const createContext = vi.fn(() => fakeCtx as unknown as AudioContext);
    const store = new SettingsStore({ storage: null, listenWindowStorage: false });
    const bus = createFxBus();
    const audio = createGameAudioController(bus, store, { createContext });
    return { fakeCtx, createContext, store, bus, audio };
  }

  it("creates one AudioContext, only on unlock, and then starts music that was asked for", () => {
    const { createContext, audio } = setup();
    expect(audio.startMusic()).toBe(false);
    expect(createContext).not.toHaveBeenCalled();

    audio.unlock();
    audio.unlock();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(audio.music.isPlaying()).toBe(true);
    audio.dispose();
  });

  it("resumes a context the browser suspended or interrupted", () => {
    const { fakeCtx, audio } = setup();
    audio.unlock();
    for (const state of ["suspended", "interrupted"]) {
      fakeCtx.state = state as AudioContextState;
      audio.engine.resumeIfNeeded();
      expect(fakeCtx.state).toBe("running");
    }
    audio.dispose();
  });

  it("stops the alarm when the player mutes, and on dispose with all timers gone", () => {
    const { store, bus, audio } = setup();
    const robbed = {
      type: "robbed",
      thiefSeat: 1,
      thiefPosPx: { x: 0, y: 0 },
      value: 1,
    } as const;
    audio.unlock();
    bus.emit(robbed);
    expect(audio.sfx.isAlarmActive()).toBe(true);
    store.toggleMute();
    expect(audio.sfx.isAlarmActive()).toBe(false);

    store.toggleMute();
    bus.emit(robbed);
    audio.startMusic();
    audio.dispose();
    expect(audio.sfx.isAlarmActive()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(bus.listenerCount).toBe(0);
  });
});

describe("NightShiftMusic lookahead, tense layer, and tab visibility pause", () => {
  it("schedules notes ahead, toggles tense layer on robbery events, and pauses when tab hides", () => {
    vi.useFakeTimers();
    const fakeCtx = createFakeAudioContext();
    const engine = new AudioEngine({
      createContext: () => fakeCtx as unknown as AudioContext,
    });
    engine.unlock();

    const bus = createFxBus();
    const music = new NightShiftMusic(engine);
    music.attachBus(bus);

    expect(music.start()).toBe(true);
    expect(music.isPlaying()).toBe(true);
    expect(fakeCtx.oscillators.length).toBeGreaterThan(0);

    bus.emit({ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 500, y: 500 }, value: 300 });
    expect(music.isTense()).toBe(true);

    fakeCtx.advanceTime(0.5);
    music.scheduleAhead();
    const oscCountBeforePause = fakeCtx.oscillators.length;

    music.pauseForHiddenTab();
    expect(music.isPlaying()).toBe(false);
    expect(music.isPausedByVisibility()).toBe(true);

    fakeCtx.advanceTime(0.5);
    music.scheduleAhead();
    expect(fakeCtx.oscillators.length).toBe(oscCountBeforePause);

    music.resumeFromHiddenTab();
    expect(music.isPlaying()).toBe(true);
    expect(music.isPausedByVisibility()).toBe(false);

    bus.emit({ type: "robberyEnded" });
    expect(music.isTense()).toBe(false);

    music.dispose();
    engine.dispose();
  });

  it("takes voices from the shared cap and gives them up to sound effects", () => {
    vi.useFakeTimers();
    const fakeCtx = createFakeAudioContext();
    const engine = new AudioEngine({
      createContext: () => fakeCtx as unknown as AudioContext,
      maxVoices: 1,
      nowMs: () => fakeCtx.currentTime * 1000,
    });
    engine.unlock();
    const music = new NightShiftMusic(engine);
    music.start();
    expect(engine.getActiveVoiceCount()).toBe(1);

    const effect = engine.acquireVoice({ soundKey: "incomeTick", priority: 10, durationMs: 50 });
    expect(effect).not.toBeNull();
    expect(engine.getActiveVoiceCount()).toBe(1);
    music.dispose();
    engine.dispose();
  });

  it("composes varied bars that stay inside the bar and always anchor the downbeat", () => {
    let state = 7;
    const random = () => {
      state = (state * 16807) % 2147483647;
      return state / 2147483647;
    };
    let chord = 0;
    const written = new Set<string>();
    const chordsUsed = new Set<number>();
    for (let barIndex = 0; barIndex < 64; barIndex += 1) {
      const bar = composeBar(barIndex, chord, random);
      chord = bar.chord;
      chordsUsed.add(chord);
      written.add(JSON.stringify(bar.notes));
      expect(bar.notes[0]).toMatchObject({ step: 0, kind: "bass", freqs: [CHORDS[chord].bass] });
      expect(bar.notes.every((note) => note.step >= 0 && note.step < STEPS_PER_BAR)).toBe(true);
    }
    expect(chordsUsed.size).toBe(CHORDS.length);
    expect(written.size).toBeGreaterThan(48);
  });
});
