import type { FxBus, GameFxEvent } from "../fx/events";
import type { AudioEngine } from "./engine";

const TEMPO_BPM = 84;
const STEP_SEC = 60 / TEMPO_BPM / 4;
export const STEPS_PER_BAR = 16;
const LOOKAHEAD_INTERVAL_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.14;
/** Below every sound effect, so gameplay always wins a voice from the music. */
const MUSIC_VOICE_PRIORITY = 5;

interface Chord {
  readonly bass: number;
  readonly voicing: readonly number[];
  /** Relative odds of the next chord, by index. */
  readonly next: readonly number[];
}

/** D dorian, all rootless voicings around middle C so any order moves smoothly. */
export const CHORDS: readonly Chord[] = [
  // Dm9
  { bass: 73.42, voicing: [174.61, 220.0, 261.63, 329.63], next: [2, 4, 2, 2] },
  // G13
  { bass: 98.0, voicing: [174.61, 246.94, 293.66, 329.63], next: [4, 1, 3, 1] },
  // Cmaj9
  { bass: 65.41, voicing: [164.81, 196.0, 246.94, 293.66], next: [4, 1, 0, 3] },
  // Am7
  { bass: 110.0, voicing: [164.81, 196.0, 261.63, 293.66], next: [5, 2, 1, 0] },
];

/** Far-off yard bells: D minor pentatonic, one at a time. */
const YARD_BELLS = [587.33, 698.46, 783.99, 880.0, 1046.5] as const;

export type MusicNoteKind = "bass" | "kick" | "clack" | "hat" | "chord" | "yardBell";

export interface MusicNote {
  readonly step: number;
  readonly kind: MusicNoteKind;
  readonly freqs: readonly number[];
  readonly level: number;
}

function pickNextChord(current: number, random: () => number): number {
  const weights = CHORDS[current].next;
  let roll = random() * weights.reduce((sum, weight) => sum + weight, 0);
  for (let i = 0; i < weights.length; i += 1) {
    roll -= weights[i];
    if (roll < 0) return i;
  }
  return 0;
}

/**
 * Writes one bar. The bass root always lands on the downbeat; the rest is chance, and the
 * drums sit out every eighth bar, so the loop keeps breathing instead of repeating.
 */
export function composeBar(
  barIndex: number,
  previousChord: number,
  random: () => number,
): { readonly chord: number; readonly notes: readonly MusicNote[] } {
  // Chords hold for two bars
  const chord = barIndex > 0 && barIndex % 2 === 0 ? pickNextChord(previousChord, random) : previousChord;
  const { bass, voicing } = CHORDS[chord];
  const notes: MusicNote[] = [];
  const add = (step: number, kind: MusicNoteKind, freqs: readonly number[], level: number) =>
    notes.push({ step, kind, freqs, level });

  add(0, "bass", [bass], 1);
  if (random() < 0.55) add(6, "bass", [bass], 0.7);
  if (random() < 0.45) add(10, "bass", [bass * 1.5], 0.75);
  if (random() < 0.25) add(14, "bass", [bass * 2], 0.55);

  if (barIndex % 2 === 0) {
    add(0, "chord", voicing, 1);
  } else if (random() < 0.45) {
    add(random() < 0.5 ? 3 : 7, "chord", voicing.slice(1), 0.65);
  }

  if (barIndex % 8 !== 7) {
    add(0, "kick", [], 1);
    if (random() < 0.7) add(8, "kick", [], 0.8);
    if (random() < 0.25) add(11, "kick", [], 0.55);
    for (const step of [4, 12]) {
      if (random() < 0.85) add(step, "clack", [], 0.7 + random() * 0.3);
    }
    for (const step of [2, 6, 10, 14]) {
      if (random() < 0.6) add(step, "hat", [], 0.5 + random() * 0.5);
    }
  }

  if (random() < 0.22) {
    const bell = YARD_BELLS[Math.floor(random() * YARD_BELLS.length) % YARD_BELLS.length];
    add(random() < 0.5 ? 5 : 13, "yardBell", [bell], 1);
  }

  return { chord, notes };
}

interface StoppableNode {
  stop(): void;
  disconnect(): void;
}

/**
 * Quiet generative night-shift music: bass, soft depot percussion and sparse chords written
 * bar by bar and scheduled slightly ahead of time. A tense layer fades in while a robbery
 * runs. Pauses while the tab is hidden.
 */
export class NightShiftMusic {
  private readonly engine: AudioEngine;
  private readonly random: () => number;

  private playing = false;
  private pausedByVisibility = false;
  private tense = false;
  private disposed = false;

  private timerId: ReturnType<typeof setInterval> | null = null;
  private nextStepTimeSec = 0;
  private step = 0;
  private barIndex = 0;
  private chord = 0;
  private bar: readonly MusicNote[] = [];

  private loopGain: GainNode | null = null;
  private tenseGain: GainNode | null = null;
  private unsubscribeBus: (() => void) | null = null;
  private visibilityBound = false;

  private readonly onVisibilityBound: () => void;

  constructor(engine: AudioEngine, random: () => number = Math.random) {
    this.engine = engine;
    this.random = random;
    this.onVisibilityBound = () => {
      if (document.hidden) {
        this.pauseForHiddenTab();
      } else {
        this.resumeFromHiddenTab();
      }
    };
  }

  public attachBus(bus: FxBus): () => void {
    this.unsubscribeBus?.();
    const unsubscribe = bus.subscribe((event: GameFxEvent) => {
      if (event.type === "robbed") {
        this.setTense(true);
      } else if (event.type === "robberyEnded" || event.type === "bell") {
        this.setTense(false);
      }
    });
    this.unsubscribeBus = unsubscribe;
    return () => {
      if (this.unsubscribeBus === unsubscribe) this.unsubscribeBus = null;
      unsubscribe();
    };
  }

  /** Returns false until the engine has an AudioContext. */
  public start(): boolean {
    if (this.disposed) return false;
    const ctx = this.engine.getContext();
    const musicBus = this.engine.getBus("music");
    if (!ctx || !musicBus) return false;
    if (this.playing) return true;

    this.ensureLayers(ctx, musicBus);
    this.bindVisibility();
    this.playing = true;
    this.step = 0;
    this.barIndex = 0;
    this.chord = 0;

    if (typeof document !== "undefined" && document.hidden) {
      this.pausedByVisibility = true;
      return true;
    }
    this.run(ctx);
    return true;
  }

  public stop(): void {
    this.playing = false;
    this.pausedByVisibility = false;
    this.stopTimer();
    this.fade(this.loopGain, 0, 0.08);
  }

  public setTense(active: boolean): void {
    if (this.tense === active) return;
    this.tense = active;
    // In quickly with the alarm, out slowly as things calm down
    this.fade(this.tenseGain, active ? 1 : 0, active ? 0.2 : 0.6);
  }

  public isPlaying(): boolean {
    return this.playing && !this.pausedByVisibility;
  }

  public isPausedByVisibility(): boolean {
    return this.pausedByVisibility;
  }

  public isTense(): boolean {
    return this.tense;
  }

  public pauseForHiddenTab(): void {
    if (!this.playing || this.pausedByVisibility) return;
    this.pausedByVisibility = true;
    this.stopTimer();
    this.fade(this.loopGain, 0, 0.08);
  }

  public resumeFromHiddenTab(): void {
    if (!this.playing || !this.pausedByVisibility || this.disposed) return;
    const ctx = this.engine.getContext();
    if (!ctx) return;
    this.pausedByVisibility = false;
    this.engine.resumeIfNeeded();
    this.run(ctx);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    if (typeof document !== "undefined" && this.visibilityBound) {
      document.removeEventListener("visibilitychange", this.onVisibilityBound);
      this.visibilityBound = false;
    }
    this.tenseGain?.disconnect();
    this.loopGain?.disconnect();
    this.tenseGain = null;
    this.loopGain = null;
  }

  /** Schedules every step that falls inside the lookahead window. */
  public scheduleAhead(): void {
    if (!this.isPlaying() || this.disposed) return;
    const ctx = this.engine.getContext();
    if (!ctx || !this.loopGain || !this.tenseGain) return;

    // After a stall, carry on from now instead of rushing through the missed steps
    if (this.nextStepTimeSec < ctx.currentTime) {
      this.nextStepTimeSec = ctx.currentTime + 0.02;
    }

    const audible = !this.engine.isMuted() && this.engine.getSettings().music > 0;
    while (this.nextStepTimeSec < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      if (this.step === 0) {
        const written = composeBar(this.barIndex, this.chord, this.random);
        this.chord = written.chord;
        this.bar = written.notes;
      }
      if (audible) {
        this.playStep(ctx, this.loopGain, this.tenseGain, this.nextStepTimeSec);
      }
      this.nextStepTimeSec += STEP_SEC;
      this.step += 1;
      if (this.step === STEPS_PER_BAR) {
        this.step = 0;
        this.barIndex += 1;
      }
    }
  }

  private run(ctx: AudioContext): void {
    this.nextStepTimeSec = ctx.currentTime + 0.05;
    this.fade(this.loopGain, 1, 0.4);
    if (this.timerId !== null) return;
    this.scheduleAhead();
    this.timerId = setInterval(() => this.scheduleAhead(), LOOKAHEAD_INTERVAL_MS);
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private ensureLayers(ctx: AudioContext, musicBus: GainNode): void {
    if (this.loopGain && this.tenseGain) return;
    this.loopGain = ctx.createGain();
    this.loopGain.gain.value = 0;
    this.loopGain.connect(musicBus);
    this.tenseGain = ctx.createGain();
    this.tenseGain.gain.value = this.tense ? 1 : 0;
    this.tenseGain.connect(this.loopGain);
  }

  private fade(node: GainNode | null, target: number, timeConstantSec: number): void {
    const ctx = this.engine.getContext();
    if (!ctx || !node) return;
    node.gain.setTargetAtTime(target, ctx.currentTime, timeConstantSec);
  }

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === "undefined") return;
    this.visibilityBound = true;
    document.addEventListener("visibilitychange", this.onVisibilityBound);
  }

  private playStep(ctx: AudioContext, main: GainNode, tense: GainNode, time: number): void {
    for (const note of this.bar) {
      if (note.step !== this.step) continue;
      switch (note.kind) {
        case "bass":
          this.playTone(ctx, main, time, note.freqs, {
            type: "triangle",
            attackSec: 0.018,
            decaySec: 0.48,
            peak: 0.24 * note.level,
            lowpassHz: 420,
          });
          break;
        case "chord":
          this.playTone(ctx, main, time, note.freqs, {
            type: "triangle",
            attackSec: 0.05,
            decaySec: 1.9,
            peak: 0.045 * note.level,
            lowpassHz: 900,
          });
          break;
        case "yardBell":
          this.playTone(ctx, main, time, note.freqs, {
            type: "sine",
            attackSec: 0.008,
            decaySec: 1.6,
            peak: 0.03,
            lowpassHz: 3000,
          });
          break;
        case "kick":
          this.playTone(ctx, main, time, [100], {
            type: "sine",
            attackSec: 0.006,
            decaySec: 0.16,
            peak: 0.2 * note.level,
            lowpassHz: 400,
            glideToHz: 44,
          });
          break;
        case "clack":
          this.playNoise(ctx, main, time, "bandpass", 1700, 0.07, 0.06 * note.level);
          break;
        case "hat":
          this.playNoise(ctx, main, time, "highpass", 6000, 0.045, 0.026 * note.level);
          break;
      }
    }

    // Written for as long as the layer is still audible, so it fades instead of stopping dead
    if (!this.tense && tense.gain.value < 0.01) return;
    if (this.step % 2 === 0) {
      const root = CHORDS[this.chord].bass * 2;
      this.playTone(ctx, tense, time, [this.step % 8 === 6 ? root * 1.0595 : root], {
        type: "sawtooth",
        attackSec: 0.008,
        decaySec: 0.17,
        peak: 0.13,
        lowpassHz: 700,
      });
    } else {
      this.playNoise(ctx, tense, time, "highpass", 5200, 0.04, 0.035);
    }
  }

  private playTone(
    ctx: AudioContext,
    destination: AudioNode,
    time: number,
    freqs: readonly number[],
    shape: {
      readonly type: OscillatorType;
      readonly attackSec: number;
      readonly decaySec: number;
      readonly peak: number;
      readonly lowpassHz: number;
      readonly glideToHz?: number;
    },
  ): void {
    this.withVoice(ctx, time, shape.decaySec, () => {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(shape.lowpassHz, time);
      const envelope = this.createEnvelope(ctx, time, shape.attackSec, shape.decaySec, shape.peak);
      filter.connect(envelope);
      envelope.connect(destination);

      const oscillators = freqs.map((freq) => {
        const osc = ctx.createOscillator();
        osc.type = shape.type;
        osc.frequency.setValueAtTime(freq, time);
        if (shape.glideToHz !== undefined) {
          osc.frequency.exponentialRampToValueAtTime(shape.glideToHz, time + 0.09);
        }
        osc.connect(filter);
        osc.start(time);
        osc.stop(time + shape.decaySec + 0.02);
        return osc;
      });
      return [...oscillators];
    });
  }

  private playNoise(
    ctx: AudioContext,
    destination: AudioNode,
    time: number,
    filterType: BiquadFilterType,
    filterHz: number,
    decaySec: number,
    peak: number,
  ): void {
    const noise = this.engine.getNoiseBuffer();
    if (!noise) return;
    this.withVoice(ctx, time, decaySec, () => {
      const source = ctx.createBufferSource();
      source.buffer = noise;
      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(filterHz, time);
      const envelope = this.createEnvelope(ctx, time, 0.003, decaySec, peak);
      source.connect(filter);
      filter.connect(envelope);
      envelope.connect(destination);
      source.start(time);
      source.stop(time + decaySec + 0.02);
      return [source];
    });
  }

  private createEnvelope(
    ctx: AudioContext,
    time: number,
    attackSec: number,
    decaySec: number,
    peak: number,
  ): GainNode {
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, time);
    envelope.gain.linearRampToValueAtTime(peak, time + attackSec);
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + decaySec);
    return envelope;
  }

  /** Takes one of the engine's voices for a note, and gives it up when an effect needs it. */
  private withVoice(
    ctx: AudioContext,
    time: number,
    decaySec: number,
    build: () => readonly StoppableNode[],
  ): void {
    let nodes: readonly StoppableNode[] = [];
    const voice = this.engine.acquireVoice({
      soundKey: "music",
      priority: MUSIC_VOICE_PRIORITY,
      durationMs: (time - ctx.currentTime + decaySec) * 1000,
      bypassThrottle: true,
      onStop: () => {
        for (const node of nodes) {
          node.stop();
          node.disconnect();
        }
      },
    });
    if (voice) nodes = build();
  }
}
