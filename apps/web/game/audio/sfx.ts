import type { FxBus, GameFxEvent } from "../fx/events";
import { ARENA_CONTRACT } from "../render/arenaData";
import type { GameSettings } from "../settings/types";
import type { AudioEngine, SpatialAudioParams, VoiceHandle } from "./engine";

const ALARM_PULSE_INTERVAL_MS = 740;

const EVENT_PRIORITY = {
  bell: 100,
  legendarySpawn: 95,
  robbedAlarm: 90,
  stealSuccess: 85,
  tagged: 80,
  bellSoon: 70,
  lockStarted: 60,
  lockEnding: 60,
  lockEnded: 60,
  buy: 50,
  place: 50,
  sell: 50,
  grab: 50,
  actionRejected: 45,
  robberyEnded: 40,
  uiClick: 30,
  incomeTick: 10,
} as const;

/** Door of a crew's base, so rivals' locks are heard from where they are. */
function doorOf(seat: number): SpatialAudioParams | undefined {
  const rect = ARENA_CONTRACT.bases[seat]?.door.pxRect;
  if (!rect) return undefined;
  return { sourcePx: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } };
}

interface ScheduledNodes {
  readonly stop: () => void;
}

function safeStopNode(node: { stop?: (when?: number) => void; disconnect?: () => void }): void {
  try {
    node.stop?.();
  } catch {
    // Node may already have stopped
  }
  try {
    node.disconnect?.();
  } catch {
    // Node may already be disconnected
  }
}

/**
 * Synthesized warehouse & freight SFX controller.
 * Every sound is generated procedurally with Web Audio oscillators, filters, and envelopes.
 * The robbery two-tone alarm loops only while being robbed and is guaranteed to stop on
 * `robberyEnded`, `bell`, mute, and `dispose()` / unmount.
 */
export class SfxController {
  private readonly engine: AudioEngine;
  private unsubscribeBus: (() => void) | null = null;

  private alarmActive = false;
  private alarmTimerId: ReturnType<typeof setInterval> | null = null;
  private alarmToneToggle = false;
  private alarmSpatial: SpatialAudioParams | undefined;
  private localSeat: number | null = null;
  private alarmVoice: VoiceHandle | null = null;
  private alarmStopNodes: (() => void) | null = null;
  private disposed = false;

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  public attachBus(bus: FxBus): () => void {
    this.unsubscribeBus?.();
    const unsub = bus.subscribe((event) => this.playEvent(event));
    this.unsubscribeBus = unsub;
    return () => {
      if (this.unsubscribeBus === unsub) {
        this.unsubscribeBus = null;
      }
      unsub();
      this.stopAlarm();
    };
  }

  /**
   * Once set, only this seat's income is heard and other crews' doors sound from where
   * they stand. Until then every event plays at full volume.
   */
  public setLocalSeat(seat: number | null): void {
    this.localSeat = seat;
  }

  private isRival(seat: number): boolean {
    return this.localSeat !== null && seat !== this.localSeat;
  }

  public handleSettingsChange(settings: GameSettings): void {
    if (settings.muted || settings.master <= 0 || settings.sfx <= 0) {
      this.stopAlarm();
    }
  }

  public isAlarmActive(): boolean {
    return this.alarmActive;
  }

  public stopAlarm(): void {
    this.alarmActive = false;
    this.alarmToneToggle = false;

    if (this.alarmTimerId !== null) {
      clearInterval(this.alarmTimerId);
      this.alarmTimerId = null;
    }

    if (this.alarmStopNodes) {
      try {
        this.alarmStopNodes();
      } catch {
        // Ignore teardown errors
      }
      this.alarmStopNodes = null;
    }

    if (this.alarmVoice) {
      this.alarmVoice.stop();
      this.alarmVoice = null;
    }
  }

  public playEvent(event: GameFxEvent): void {
    if (this.disposed) return;

    switch (event.type) {
      case "robbed":
        // Panned towards the thief, never quieter: it is the player's own alarm
        this.startAlarm({ sourcePx: event.thiefPosPx, distanceGain: 1 });
        return;

      case "robberyEnded":
        this.stopAlarm();
        this.playLatchRelease();
        return;

      case "bell":
        this.stopAlarm();
        this.playShiftBell();
        return;

      case "legendarySpawn":
        // Announced to the whole arena, so distance does not fade it
        this.playLegendarySting({ sourcePx: { x: event.xPx, y: event.yPx }, distanceGain: 1 });
        return;

      case "stealSuccess":
        this.playStealSuccess();
        return;

      case "tagged":
        this.playTaggedStamp({ sourcePx: { x: event.xPx, y: event.yPx } });
        return;

      case "lockStarted":
        this.playDoorLockClunk(this.isRival(event.seat) ? doorOf(event.seat) : undefined);
        return;

      case "lockEnding":
        this.playLockWarningPip(this.isRival(event.seat) ? doorOf(event.seat) : undefined);
        return;

      case "lockEnded":
        this.playDoorUnlockRelease(this.isRival(event.seat) ? doorOf(event.seat) : undefined);
        return;

      case "incomeTick":
        if (event.amount > 0 && !this.isRival(event.seat)) {
          this.playCoinTick();
        }
        return;

      case "buy":
        this.playBuyStamp();
        return;

      case "place":
        this.playCrateThunk();
        return;

      case "sell":
        this.playSellRegister();
        return;

      case "grab":
        this.playBeltGrabClunk();
        return;

      case "actionRejected":
        this.playActionRejected();
        return;

      case "bellSoon":
        this.playBellCountdownTick(event.secondsLeft);
        return;

      case "uiClick":
        this.playUiClick();
        return;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAlarm();
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
  }

  // ---------------- Alarm loop ----------------

  private startAlarm(spatial: SpatialAudioParams): void {
    if (this.disposed || this.engine.isMuted()) {
      this.stopAlarm();
      return;
    }

    // Repeated `robbed` events move the running alarm; they never stack a second one
    this.alarmSpatial = spatial;
    if (this.alarmActive) {
      return;
    }

    this.alarmActive = true;
    this.alarmToneToggle = false;
    this.triggerAlarmPulse();

    this.alarmTimerId = setInterval(() => {
      if (!this.alarmActive || this.disposed || this.engine.isMuted()) {
        this.stopAlarm();
        return;
      }
      this.triggerAlarmPulse();
    }, ALARM_PULSE_INTERVAL_MS);
  }

  private triggerAlarmPulse(): void {
    const ctx = this.engine.getContext();
    if (!ctx || this.engine.isMuted()) return;

    // Release previous pulse before firing the next alternating tone
    if (this.alarmStopNodes) {
      this.alarmStopNodes();
      this.alarmStopNodes = null;
    }
    if (this.alarmVoice) {
      this.alarmVoice.stop();
      this.alarmVoice = null;
    }

    const highTone = !this.alarmToneToggle;
    this.alarmToneToggle = highTone;

    let stopNodes: (() => void) | null = null;
    const voice = this.engine.acquireVoice({
      soundKey: "robbedAlarm",
      priority: EVENT_PRIORITY.robbedAlarm,
      durationMs: 360,
      bypassThrottle: true,
      onStop: () => {
        stopNodes?.();
      },
    });
    if (!voice) return;

    const out = this.engine.createVoiceOutput("sfx", this.alarmSpatial);
    if (!out) {
      voice.stop();
      return;
    }

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(highTone ? 660 : 510, now);

    filter.type = "bandpass";
    filter.frequency.setValueAtTime(highTone ? 1100 : 880, now);
    filter.Q.setValueAtTime(2.6, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.17, now + 0.025);
    env.gain.setValueAtTime(0.16, now + 0.22);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

    osc.connect(filter);
    filter.connect(env);
    env.connect(out.input);

    osc.start(now);
    osc.stop(now + 0.36);

    stopNodes = () => {
      safeStopNode(osc);
      safeStopNode(filter);
      safeStopNode(env);
      out.disconnect();
    };

    this.alarmVoice = voice;
    this.alarmStopNodes = stopNodes;
  }

  // ---------------- Synthesized depot sounds ----------------

  private playSynth(
    soundKey: string,
    priority: number,
    durationMs: number,
    spatial: SpatialAudioParams | undefined,
    build: (ctx: AudioContext, destination: AudioNode, now: number) => ScheduledNodes,
  ): boolean {
    if (this.disposed || this.engine.isMuted()) return false;
    const ctx = this.engine.getContext();
    if (!ctx) return false;

    let scheduled: ScheduledNodes | null = null;
    let out: { readonly input: GainNode; readonly disconnect: () => void } | null = null;

    const voice = this.engine.acquireVoice({
      soundKey,
      priority,
      durationMs,
      onStop: () => {
        scheduled?.stop();
        out?.disconnect();
      },
    });
    if (!voice) return false;

    out = this.engine.createVoiceOutput("sfx", spatial);
    if (!out) {
      voice.stop();
      return false;
    }

    scheduled = build(ctx, out.input, ctx.currentTime);
    return true;
  }

  private playLegendarySting(spatial?: SpatialAudioParams): void {
    this.playSynth("legendarySpawn", EVENT_PRIORITY.legendarySpawn, 760, spatial, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];

      // Warm sub impact
      const sub = ctx.createOscillator();
      const subEnv = ctx.createGain();
      sub.type = "sine";
      sub.frequency.setValueAtTime(110, now);
      sub.frequency.exponentialRampToValueAtTime(55, now + 0.35);
      subEnv.gain.setValueAtTime(0.0001, now);
      subEnv.gain.linearRampToValueAtTime(0.32, now + 0.02);
      subEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      sub.connect(subEnv);
      subEnv.connect(dest);
      sub.start(now);
      sub.stop(now + 0.45);
      nodes.push(sub, subEnv);

      // Brassy sodium fifth + octave chime chord (D4, A4, D5, F#5)
      const freqs = [293.66, 440, 587.33, 739.99];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const env = ctx.createGain();
        const start = now + idx * 0.045;

        osc.type = idx < 2 ? "triangle" : "sawtooth";
        osc.frequency.setValueAtTime(f, start);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2800, start);
        filter.frequency.exponentialRampToValueAtTime(900, start + 0.55);

        env.gain.setValueAtTime(0.0001, start);
        env.gain.linearRampToValueAtTime(idx < 2 ? 0.14 : 0.08, start + 0.025);
        env.gain.exponentialRampToValueAtTime(0.0001, start + 0.62);

        osc.connect(filter);
        filter.connect(env);
        env.connect(dest);
        osc.start(start);
        osc.stop(start + 0.66);
        nodes.push(osc, filter, env);
      });

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playStealSuccess(): void {
    this.playSynth("stealSuccess", EVENT_PRIORITY.stealSuccess, 520, undefined, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];
      // Cash register rising triad (A4 -> C#5 -> E5 -> A5)
      const notes = [440, 554.37, 659.25, 880];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        const t = now + i * 0.06;

        osc.type = i === notes.length - 1 ? "triangle" : "sine";
        osc.frequency.setValueAtTime(this.engine.randomPitch(freq, 0.012), t);

        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(0.19, t + 0.012);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);

        osc.connect(env);
        env.connect(dest);
        osc.start(t);
        osc.stop(t + 0.26);
        nodes.push(osc, env);
      });

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playTaggedStamp(spatial?: SpatialAudioParams): void {
    this.playSynth("tagged", EVENT_PRIORITY.tagged, 300, spatial, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];

      // Heavy rubber stamp thwack body
      const body = ctx.createOscillator();
      const bodyEnv = ctx.createGain();
      body.type = "triangle";
      body.frequency.setValueAtTime(210, now);
      body.frequency.exponentialRampToValueAtTime(62, now + 0.11);
      bodyEnv.gain.setValueAtTime(0.0001, now);
      bodyEnv.gain.linearRampToValueAtTime(0.34, now + 0.008);
      bodyEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      body.connect(bodyEnv);
      bodyEnv.connect(dest);
      body.start(now);
      body.stop(now + 0.16);
      nodes.push(body, bodyEnv);

      // Paper slap noise burst
      const noiseBuf = this.engine.getNoiseBuffer();
      if (noiseBuf) {
        const noise = ctx.createBufferSource();
        const filter = ctx.createBiquadFilter();
        const nEnv = ctx.createGain();
        noise.buffer = noiseBuf;
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(1450, now);
        filter.Q.setValueAtTime(1.4, now);
        nEnv.gain.setValueAtTime(0.26, now);
        nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
        noise.connect(filter);
        filter.connect(nEnv);
        nEnv.connect(dest);
        noise.start(now);
        noise.stop(now + 0.09);
        nodes.push(noise, filter, nEnv);
      }

      // Snap-back elastic zip
      const zip = ctx.createOscillator();
      const zipEnv = ctx.createGain();
      zip.type = "sine";
      zip.frequency.setValueAtTime(320, now + 0.06);
      zip.frequency.exponentialRampToValueAtTime(980, now + 0.22);
      zipEnv.gain.setValueAtTime(0.0001, now + 0.06);
      zipEnv.gain.linearRampToValueAtTime(0.14, now + 0.08);
      zipEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
      zip.connect(zipEnv);
      zipEnv.connect(dest);
      zip.start(now + 0.06);
      zip.stop(now + 0.27);
      nodes.push(zip, zipEnv);

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playDoorLockClunk(spatial?: SpatialAudioParams): void {
    this.playSynth("lockStarted", EVENT_PRIORITY.lockStarted, 220, spatial, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];

      // Steel deadbolt slam
      const thud = ctx.createOscillator();
      const thudEnv = ctx.createGain();
      thud.type = "triangle";
      thud.frequency.setValueAtTime(150, now);
      thud.frequency.exponentialRampToValueAtTime(52, now + 0.12);
      thudEnv.gain.setValueAtTime(0.0001, now);
      thudEnv.gain.linearRampToValueAtTime(0.32, now + 0.008);
      thudEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
      thud.connect(thudEnv);
      thudEnv.connect(dest);
      thud.start(now);
      thud.stop(now + 0.18);
      nodes.push(thud, thudEnv);

      // Metallic latch click
      const click = ctx.createOscillator();
      const clickEnv = ctx.createGain();
      click.type = "square";
      click.frequency.setValueAtTime(1240, now + 0.045);
      click.frequency.exponentialRampToValueAtTime(640, now + 0.1);
      clickEnv.gain.setValueAtTime(0.0001, now + 0.045);
      clickEnv.gain.linearRampToValueAtTime(0.1, now + 0.052);
      clickEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      click.connect(clickEnv);
      clickEnv.connect(dest);
      click.start(now + 0.045);
      click.stop(now + 0.13);
      nodes.push(click, clickEnv);

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playLockWarningPip(spatial?: SpatialAudioParams): void {
    this.playSynth("lockEnding", EVENT_PRIORITY.lockEnding, 220, spatial, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];
      [0, 0.095].forEach((offset) => {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(780, now + offset);
        env.gain.setValueAtTime(0.0001, now + offset);
        env.gain.linearRampToValueAtTime(0.14, now + offset + 0.01);
        env.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.075);
        osc.connect(env);
        env.connect(dest);
        osc.start(now + offset);
        osc.stop(now + offset + 0.085);
        nodes.push(osc, env);
      });
      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playDoorUnlockRelease(spatial?: SpatialAudioParams): void {
    this.playSynth("lockEnded", EVENT_PRIORITY.lockEnded, 200, spatial, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];

      const noiseBuf = this.engine.getNoiseBuffer();
      if (noiseBuf) {
        const hiss = ctx.createBufferSource();
        const filter = ctx.createBiquadFilter();
        const env = ctx.createGain();
        hiss.buffer = noiseBuf;
        filter.type = "highpass";
        filter.frequency.setValueAtTime(2200, now);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.12, now + 0.015);
        env.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
        hiss.connect(filter);
        filter.connect(env);
        env.connect(dest);
        hiss.start(now);
        hiss.stop(now + 0.15);
        nodes.push(hiss, filter, env);
      }

      const clack = ctx.createOscillator();
      const clackEnv = ctx.createGain();
      clack.type = "triangle";
      clack.frequency.setValueAtTime(340, now + 0.03);
      clack.frequency.exponentialRampToValueAtTime(160, now + 0.12);
      clackEnv.gain.setValueAtTime(0.0001, now + 0.03);
      clackEnv.gain.linearRampToValueAtTime(0.18, now + 0.038);
      clackEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      clack.connect(clackEnv);
      clackEnv.connect(dest);
      clack.start(now + 0.03);
      clack.stop(now + 0.16);
      nodes.push(clack, clackEnv);

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playLatchRelease(): void {
    this.playSynth("robberyEnded", EVENT_PRIORITY.robberyEnded, 140, undefined, (ctx, dest, now) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(360, now + 0.09);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.1, now + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.12);
      return { stop: () => { safeStopNode(osc); safeStopNode(env); } };
    });
  }

  private playCoinTick(): void {
    // Low-priority, calm, slightly pitch-varied coin tick so 36 pedestals stay pleasant
    this.playSynth("incomeTick", EVENT_PRIORITY.incomeTick, 90, undefined, (ctx, dest, now) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(this.engine.randomPitch(1480, 0.06), now);
      osc.frequency.exponentialRampToValueAtTime(this.engine.randomPitch(1960, 0.04), now + 0.045);

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.055, now + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.085);

      return { stop: () => { safeStopNode(osc); safeStopNode(env); } };
    });
  }

  private playBuyStamp(): void {
    this.playSynth("buy", EVENT_PRIORITY.buy, 160, undefined, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];

      // Freight stamp thunk
      const thunk = ctx.createOscillator();
      const thunkEnv = ctx.createGain();
      thunk.type = "triangle";
      thunk.frequency.setValueAtTime(this.engine.randomPitch(220, 0.04), now);
      thunk.frequency.exponentialRampToValueAtTime(95, now + 0.07);
      thunkEnv.gain.setValueAtTime(0.0001, now);
      thunkEnv.gain.linearRampToValueAtTime(0.22, now + 0.006);
      thunkEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
      thunk.connect(thunkEnv);
      thunkEnv.connect(dest);
      thunk.start(now);
      thunk.stop(now + 0.1);
      nodes.push(thunk, thunkEnv);

      // Register confirmation ping
      const ping = ctx.createOscillator();
      const pingEnv = ctx.createGain();
      ping.type = "sine";
      ping.frequency.setValueAtTime(this.engine.randomPitch(880, 0.03), now + 0.035);
      pingEnv.gain.setValueAtTime(0.0001, now + 0.035);
      pingEnv.gain.linearRampToValueAtTime(0.14, now + 0.043);
      pingEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      ping.connect(pingEnv);
      pingEnv.connect(dest);
      ping.start(now + 0.035);
      ping.stop(now + 0.15);
      nodes.push(ping, pingEnv);

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playCrateThunk(): void {
    this.playSynth("place", EVENT_PRIORITY.place, 140, undefined, (ctx, dest, now) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(this.engine.randomPitch(175, 0.05), now);
      osc.frequency.exponentialRampToValueAtTime(68, now + 0.095);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.28, now + 0.007);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.13);
      return { stop: () => { safeStopNode(osc); safeStopNode(env); } };
    });
  }

  private playSellRegister(): void {
    this.playSynth("sell", EVENT_PRIORITY.sell, 190, undefined, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];
      [660, 990].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        const t = now + idx * 0.05;
        osc.type = "sine";
        osc.frequency.setValueAtTime(this.engine.randomPitch(freq, 0.03), t);
        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(0.16, t + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
        osc.connect(env);
        env.connect(dest);
        osc.start(t);
        osc.stop(t + 0.13);
        nodes.push(osc, env);
      });
      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playBeltGrabClunk(): void {
    this.playSynth("grab", EVENT_PRIORITY.grab, 130, undefined, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];
      const clunk = ctx.createOscillator();
      const clunkEnv = ctx.createGain();
      clunk.type = "square";
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(920, now);

      clunk.frequency.setValueAtTime(this.engine.randomPitch(260, 0.05), now);
      clunk.frequency.exponentialRampToValueAtTime(420, now + 0.055);
      clunkEnv.gain.setValueAtTime(0.0001, now);
      clunkEnv.gain.linearRampToValueAtTime(0.16, now + 0.007);
      clunkEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);

      clunk.connect(filter);
      filter.connect(clunkEnv);
      clunkEnv.connect(dest);
      clunk.start(now);
      clunk.stop(now + 0.11);
      nodes.push(clunk, filter, clunkEnv);

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playActionRejected(): void {
    this.playSynth("actionRejected", EVENT_PRIORITY.actionRejected, 190, undefined, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];
      [0, 0.08].forEach((offset, idx) => {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const env = ctx.createGain();

        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(idx === 0 ? 165 : 138, now + offset);
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(520, now + offset);

        env.gain.setValueAtTime(0.0001, now + offset);
        env.gain.linearRampToValueAtTime(0.16, now + offset + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.068);

        osc.connect(filter);
        filter.connect(env);
        env.connect(dest);
        osc.start(now + offset);
        osc.stop(now + offset + 0.075);
        nodes.push(osc, filter, env);
      });
      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playBellCountdownTick(secondsLeft: number): void {
    this.playSynth("bellSoon", EVENT_PRIORITY.bellSoon, 120, undefined, (ctx, dest, now) => {
      const urgency = Math.max(0, Math.min(10, 11 - secondsLeft));
      const freq = 620 + urgency * 36;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.11);
      return { stop: () => { safeStopNode(osc); safeStopNode(env); } };
    });
  }

  private playShiftBell(): void {
    // Classic industrial depot brass bell: inharmonic partial stack with long metallic ring
    this.playSynth("bell", EVENT_PRIORITY.bell, 1250, undefined, (ctx, dest, now) => {
      const nodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];
      const partials = [
        { freq: 523.25, gain: 0.2, decay: 1.15 },
        { freq: 1046.5, gain: 0.12, decay: 0.85 },
        { freq: 1412.0, gain: 0.09, decay: 0.68 },
        { freq: 2110.0, gain: 0.06, decay: 0.45 },
      ];

      partials.forEach((p) => {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(p.freq, now);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(p.gain, now + 0.006);
        env.gain.exponentialRampToValueAtTime(0.0001, now + p.decay);
        osc.connect(env);
        env.connect(dest);
        osc.start(now);
        osc.stop(now + p.decay + 0.04);
        nodes.push(osc, env);
      });

      return { stop: () => nodes.forEach(safeStopNode) };
    });
  }

  private playUiClick(): void {
    this.playSynth("uiClick", EVENT_PRIORITY.uiClick, 50, undefined, (ctx, dest, now) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(this.engine.randomPitch(1120, 0.05), now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.025);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.085, now + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
      osc.connect(env);
      env.connect(dest);
      osc.start(now);
      osc.stop(now + 0.04);
      return { stop: () => { safeStopNode(osc); safeStopNode(env); } };
    });
  }
}
