import type { WorldPointPx } from "../fx/events";
import { DEFAULT_SETTINGS } from "../settings/store";
import type { GameSettings } from "../settings/types";

export const MAX_AUDIO_VOICES = 16;
export const MIN_SOUND_INTERVAL_MS = 40;
export const DEFAULT_SPATIAL_MAX_DISTANCE_PX = 960;

export type AudioBusName = "sfx" | "music";

export interface SpatialAudioParams {
  readonly sourcePx?: WorldPointPx;
  readonly listenerPx?: WorldPointPx;
  readonly maxDistancePx?: number;
  /** Explicit stereo pan in [-1, 1] if already computed. */
  readonly pan?: number;
  /** Explicit gain multiplier in [0, 1] if already computed. */
  readonly distanceGain?: number;
}

export interface SpatialMixResult {
  readonly pan: number;
  readonly gainScale: number;
}

export interface VoiceHandle {
  readonly id: number;
  readonly soundKey: string;
  readonly priority: number;
  readonly startedAtMs: number;
  readonly stop: () => void;
}

export interface VoiceRequest {
  readonly soundKey: string;
  readonly priority: number;
  readonly durationMs: number;
  /** Set true to bypass per-sound throttle (e.g., sequenced notes on different beats). */
  readonly bypassThrottle?: boolean;
  /** Invoked if this voice is stolen by a higher-priority voice or engine disposal. */
  readonly onStop?: () => void;
}

export interface AudioEngineOptions {
  readonly maxVoices?: number;
  readonly minSoundIntervalMs?: number;
  readonly createContext?: () => AudioContext | null;
  readonly nowMs?: () => number;
  readonly random?: () => number;
}

const GESTURE_EVENTS = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function defaultNowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function defaultCreateAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const globalObj = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = globalObj.AudioContext ?? globalObj.webkitAudioContext;
  if (typeof Ctor !== "function") return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Applies subtle proportional pitch variation (`variance = 0.04` => +/- 4%).
 */
export function applyPitchVariation(
  baseFrequencyHz: number,
  variance = 0.04,
  rand: () => number = Math.random,
): number {
  if (!Number.isFinite(baseFrequencyHz) || baseFrequencyHz <= 0) return 440;
  const safeVar = clamp(variance, 0, 0.25);
  const delta = (rand() * 2 - 1) * safeVar;
  return baseFrequencyHz * (1 + delta);
}

/**
 * Computes stereo pan [-0.9, 0.9] and distance attenuation [0.18, 1] from arena positions.
 */
export function computeSpatialMix(
  listenerPx: WorldPointPx | undefined,
  sourcePx: WorldPointPx | undefined,
  maxDistancePx: number = DEFAULT_SPATIAL_MAX_DISTANCE_PX,
): SpatialMixResult {
  if (!listenerPx || !sourcePx) {
    return { pan: 0, gainScale: 1 };
  }

  const safeMax = Number.isFinite(maxDistancePx) && maxDistancePx > 0
    ? maxDistancePx
    : DEFAULT_SPATIAL_MAX_DISTANCE_PX;

  const dx = sourcePx.x - listenerPx.x;
  const dy = sourcePx.y - listenerPx.y;
  const dist = Math.hypot(dx, dy);

  const pan = clamp(dx / (safeMax * 0.65), -0.9, 0.9);
  const normalizedDist = clamp(dist / safeMax, 0, 1);
  // Smooth rolloff down to 0.18 floor so distant arena events stay subtly audible
  const gainScale = 1 - normalizedDist * normalizedDist * 0.82;

  return {
    pan: Math.round(pan * 1000) / 1000,
    gainScale: Math.round(gainScale * 1000) / 1000,
  };
}

interface ActiveVoiceRecord {
  readonly id: number;
  readonly soundKey: string;
  readonly priority: number;
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
  onStop?: () => void;
  released: boolean;
}

/**
 * Synthesized Web Audio engine with:
 * - Single AudioContext created on first user gesture and resumed after tab switch
 * - Master, SFX, and Music gain buses routed through a brickwall limiter
 * - Max 16 concurrent voices with priority stealing
 * - Per-sound 40 ms throttle
 * - Optional stereo pan and distance falloff
 * - Full SSR safety and zero-op fallback when AudioContext is unavailable
 */
export class AudioEngine {
  public readonly maxVoices: number;
  public readonly minSoundIntervalMs: number;

  private readonly createContextFn: () => AudioContext | null;
  private readonly nowMsFn: () => number;
  private readonly randomFn: () => number;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private settings: GameSettings = DEFAULT_SETTINGS;
  private listenerPx: WorldPointPx | undefined;

  private readonly activeVoices = new Map<number, ActiveVoiceRecord>();
  private readonly lastPlayedAtMs = new Map<string, number>();
  private nextVoiceId = 1;

  private readonly unlockListeners = new Set<() => void>();
  private gestureBound = false;
  private visibilityBound = false;
  private disposed = false;

  private readonly onGestureBound: () => void;
  private readonly onVisibilityBound: () => void;

  constructor(options: AudioEngineOptions = {}) {
    this.maxVoices = Math.max(1, Math.trunc(options.maxVoices ?? MAX_AUDIO_VOICES));
    this.minSoundIntervalMs = Math.max(0, options.minSoundIntervalMs ?? MIN_SOUND_INTERVAL_MS);
    this.createContextFn = options.createContext ?? defaultCreateAudioContext;
    this.nowMsFn = options.nowMs ?? defaultNowMs;
    this.randomFn = options.random ?? Math.random;

    this.onGestureBound = () => {
      // Some events (Escape, the start of a touch) don't count as a user gesture. Creating
      // the context there leaves it blocked and logs a browser warning, so wait for the next.
      if (typeof navigator !== "undefined" && navigator.userActivation?.isActive === false) return;
      this.unlock();
    };
    this.onVisibilityBound = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        this.resumeIfNeeded();
      }
    };
  }

  /**
   * Attaches first-gesture unlock and tab-switch resume listeners in browser environments.
   * Safe to call multiple times or during SSR (no-op on server).
   */
  public bindLifecycleListeners(): void {
    if (this.disposed) return;

    if (typeof window !== "undefined" && !this.gestureBound) {
      this.gestureBound = true;
      for (const type of GESTURE_EVENTS) {
        // Capture: the context must exist before the click's own handlers emit a sound
        window.addEventListener(type, this.onGestureBound, { passive: true, capture: true });
      }
    }

    if (typeof document !== "undefined" && !this.visibilityBound) {
      this.visibilityBound = true;
      document.addEventListener("visibilitychange", this.onVisibilityBound);
    }
  }

  /**
   * Creates (once) and resumes the single AudioContext. Call inside a user gesture handler.
   */
  public unlock(): AudioContext | null {
    if (this.disposed) return null;

    if (!this.ctx) {
      const created = this.createContextFn();
      if (!created) return null;

      this.ctx = created;
      this.masterGain = created.createGain();
      this.sfxGain = created.createGain();
      this.musicGain = created.createGain();

      if (typeof created.createDynamicsCompressor === "function") {
        const comp = created.createDynamicsCompressor();
        comp.threshold.value = -3;
        comp.knee.value = 6;
        comp.ratio.value = 12;
        comp.attack.value = 0.002;
        comp.release.value = 0.1;
        this.limiter = comp;

        this.sfxGain.connect(this.masterGain);
        this.musicGain.connect(this.masterGain);
        this.masterGain.connect(comp);
        comp.connect(created.destination);
      } else {
        this.sfxGain.connect(this.masterGain);
        this.musicGain.connect(this.masterGain);
        this.masterGain.connect(created.destination);
      }

      this.applyBusGains(true);
      this.resumeIfNeeded();
      for (const listener of Array.from(this.unlockListeners)) listener();
      return this.ctx;
    }

    this.resumeIfNeeded();
    return this.ctx;
  }

  /** Runs `listener` when the AudioContext is first created. */
  public onUnlock(listener: () => void): () => void {
    this.unlockListeners.add(listener);
    return () => {
      this.unlockListeners.delete(listener);
    };
  }

  public resumeIfNeeded(): void {
    if (this.disposed || !this.ctx) return;
    // Anything but running or closed: iOS also reports "interrupted" after a call
    if (this.ctx.state === "running" || this.ctx.state === "closed") return;
    this.ctx.resume().catch(() => {
      // Blocked outside a user gesture; the next gesture tries again
    });
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state !== "closed";
  }

  public getBus(bus: AudioBusName): GainNode | null {
    return bus === "music" ? this.musicGain : this.sfxGain;
  }

  public applySettings(settings: GameSettings): void {
    this.settings = settings;
    this.applyBusGains(false);
  }

  public getSettings(): GameSettings {
    return this.settings;
  }

  public isMuted(): boolean {
    return this.settings.muted || this.settings.master <= 0;
  }

  public setListenerPosition(posPx: WorldPointPx | undefined): void {
    this.listenerPx = posPx;
  }

  public getListenerPosition(): WorldPointPx | undefined {
    return this.listenerPx;
  }

  public randomPitch(baseFrequencyHz: number, variance = 0.04): number {
    return applyPitchVariation(baseFrequencyHz, variance, this.randomFn);
  }

  /**
   * Returns a cached 1-second mono white-noise buffer for percussive/freight synthesis.
   */
  public getNoiseBuffer(): AudioBuffer | null {
    if (!this.ctx || typeof this.ctx.createBuffer !== "function") return null;
    if (this.noiseBuffer) return this.noiseBuffer;

    const sampleRate = this.ctx.sampleRate || 44100;
    const length = Math.max(1024, Math.floor(sampleRate * 1.0));
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    // Deterministic xorshift noise so tests & sound character stay consistent
    let state = 0x51a7c4e9;
    for (let i = 0; i < length; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      data[i] = ((state >>> 0) / 0xffffffff) * 2 - 1;
    }

    this.noiseBuffer = buffer;
    return buffer;
  }

  /**
   * Creates an output GainNode (optionally routed through a StereoPannerNode)
   * connected to the requested bus with spatial pan & distance attenuation applied.
   */
  public createVoiceOutput(
    bus: AudioBusName,
    spatial?: SpatialAudioParams,
  ): { readonly input: GainNode; readonly disconnect: () => void } | null {
    const ctx = this.ctx;
    const targetBus = this.getBus(bus);
    if (!ctx || !targetBus) return null;

    const mix = computeSpatialMix(
      spatial?.listenerPx ?? this.listenerPx,
      spatial?.sourcePx,
      spatial?.maxDistancePx,
    );
    const pan = spatial?.pan !== undefined ? clamp(spatial.pan, -1, 1) : mix.pan;
    const gainScale =
      spatial?.distanceGain !== undefined ? clamp(spatial.distanceGain, 0, 1) : mix.gainScale;

    const gainNode = ctx.createGain();
    gainNode.gain.value = gainScale;

    let panner: StereoPannerNode | null = null;
    if (Math.abs(pan) > 0.01 && typeof ctx.createStereoPanner === "function") {
      panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gainNode.connect(panner);
      panner.connect(targetBus);
    } else {
      gainNode.connect(targetBus);
    }

    return {
      input: gainNode,
      disconnect: () => {
        try {
          gainNode.disconnect();
        } catch {
          // Already disconnected
        }
        if (panner) {
          try {
            panner.disconnect();
          } catch {
            // Already disconnected
          }
        }
      },
    };
  }

  /**
   * Attempts to allocate one of the `maxVoices` (16) voice slots, enforcing:
   * 1. Per-sound 40 ms throttle (`minSoundIntervalMs`)
   * 2. Priority voice stealing when all slots are busy
   *
   * Returns a VoiceHandle on success or `null` if throttled/dropped.
   */
  public acquireVoice(request: VoiceRequest): VoiceHandle | null {
    if (this.disposed) return null;

    const now = this.nowMsFn();
    this.pruneExpiredVoices(now);

    if (!request.bypassThrottle && this.minSoundIntervalMs > 0) {
      const lastAt = this.lastPlayedAtMs.get(request.soundKey);
      if (lastAt !== undefined && now - lastAt < this.minSoundIntervalMs) {
        return null;
      }
    }

    if (this.activeVoices.size >= this.maxVoices) {
      const victim = this.findStealableVoice(request.priority);
      if (!victim) {
        return null;
      }
      this.releaseVoiceRecord(victim, true);
    }

    const id = this.nextVoiceId++;
    const safeDuration = Math.max(10, Number.isFinite(request.durationMs) ? request.durationMs : 120);

    const record: ActiveVoiceRecord = {
      id,
      soundKey: request.soundKey,
      priority: request.priority,
      startedAtMs: now,
      expiresAtMs: now + safeDuration,
      onStop: request.onStop,
      released: false,
    };

    this.activeVoices.set(id, record);
    if (!request.bypassThrottle) {
      this.lastPlayedAtMs.set(request.soundKey, now);
    }

    return {
      id,
      soundKey: record.soundKey,
      priority: record.priority,
      startedAtMs: record.startedAtMs,
      stop: () => {
        this.releaseVoiceRecord(record, true);
      },
    };
  }

  public getActiveVoiceCount(): number {
    this.pruneExpiredVoices(this.nowMsFn());
    return this.activeVoices.size;
  }

  public stopAllVoices(): void {
    for (const record of Array.from(this.activeVoices.values())) {
      this.releaseVoiceRecord(record, true);
    }
    this.activeVoices.clear();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.stopAllVoices();

    if (typeof window !== "undefined" && this.gestureBound) {
      for (const type of GESTURE_EVENTS) {
        window.removeEventListener(type, this.onGestureBound, { capture: true });
      }
      this.gestureBound = false;
    }

    if (typeof document !== "undefined" && this.visibilityBound) {
      document.removeEventListener("visibilitychange", this.onVisibilityBound);
      this.visibilityBound = false;
    }

    if (this.ctx) {
      this.ctx.close().catch(() => {
        // Already closed
      });
    }

    this.ctx = null;
    this.masterGain = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.limiter = null;
    this.noiseBuffer = null;
    this.lastPlayedAtMs.clear();
    this.unlockListeners.clear();
  }

  private pruneExpiredVoices(nowMs: number): void {
    for (const record of Array.from(this.activeVoices.values())) {
      if (nowMs >= record.expiresAtMs) {
        this.releaseVoiceRecord(record, false);
      }
    }
  }

  private findStealableVoice(incomingPriority: number): ActiveVoiceRecord | null {
    let victim: ActiveVoiceRecord | null = null;
    for (const voice of this.activeVoices.values()) {
      if (voice.priority >= incomingPriority) continue;
      if (
        victim === null ||
        voice.priority < victim.priority ||
        (voice.priority === victim.priority && voice.startedAtMs < victim.startedAtMs)
      ) {
        victim = voice;
      }
    }
    return victim;
  }

  private releaseVoiceRecord(record: ActiveVoiceRecord, invokeCallback: boolean): void {
    if (record.released) return;
    record.released = true;
    this.activeVoices.delete(record.id);
    if (invokeCallback && record.onStop) {
      try {
        record.onStop();
      } catch {
        // Ignore node teardown errors
      }
    }
  }

  private applyBusGains(immediate: boolean): void {
    if (!this.ctx || !this.masterGain || !this.sfxGain || !this.musicGain) return;

    const masterTarget = this.settings.muted ? 0 : clamp(this.settings.master, 0, 1);
    const sfxTarget = clamp(this.settings.sfx, 0, 1);
    const musicTarget = clamp(this.settings.music, 0, 1);

    const now = this.ctx.currentTime ?? 0;

    if (immediate || typeof this.masterGain.gain.setTargetAtTime !== "function") {
      this.masterGain.gain.value = masterTarget;
      this.sfxGain.gain.value = sfxTarget;
      this.musicGain.gain.value = musicTarget;
      return;
    }

    this.masterGain.gain.setTargetAtTime(masterTarget, now, 0.015);
    this.sfxGain.gain.setTargetAtTime(sfxTarget, now, 0.015);
    this.musicGain.gain.setTargetAtTime(musicTarget, now, 0.025);
  }
}
