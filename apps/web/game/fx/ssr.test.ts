import { describe, expect, it } from "vitest";
import { buildTwoMinutePlaytest } from "../../app/dev/fx/playtestScript";
import type { GameFxEventType } from "./events";

const MODULES = {
  events: () => import("./events"),
  hitStop: () => import("./hitStop"),
  arrowMath: () => import("./arrowMath"),
  confetti: () => import("./confetti"),
  useTimedNotice: () => import("./useTimedNotice"),
  FxOverlay: () => import("./FxOverlay"),
  fx: () => import("./index"),
  legendaryBeam: () => import("./three/legendaryBeam"),
  coinPool: () => import("./three/coinPool"),
  snapTrail: () => import("./three/snapTrail"),
  cameraShake: () => import("./three/cameraShake"),
  projector: () => import("./three/projector"),
  ArenaFx3D: () => import("./three/ArenaFx3D"),
  three: () => import("./three/index"),
  engine: () => import("../audio/engine"),
  sfx: () => import("../audio/sfx"),
  music: () => import("../audio/music"),
  audio: () => import("../audio/index"),
  store: () => import("../settings/store"),
  SettingsPanel: () => import("../settings/SettingsPanel"),
  settings: () => import("../settings/index"),
};

describe("server rendering", () => {
  it.each(Object.entries(MODULES))("imports %s without browser globals", async (_name, load) => {
    expect(typeof window).toBe("undefined");
    expect(Object.keys(await load()).length).toBeGreaterThan(0);
  });

  it("serves default settings and a silent audio controller", async () => {
    const { DEFAULT_SETTINGS, settingsStore } = await import("../settings/store");
    const { createGameAudioController } = await import("../audio/index");
    const { createFxBus } = await import("./events");

    expect(settingsStore.getServerSnapshot()).toEqual(DEFAULT_SETTINGS);
    const bus = createFxBus();
    const audio = createGameAudioController(bus);
    expect(audio.unlock()).toBe(false);
    expect(audio.startMusic()).toBe(false);
    expect(() => bus.emit({ type: "buy" })).not.toThrow();
    audio.dispose();
  });
});

describe("scripted playtest", () => {
  it("sends every event type inside two minutes and ends on the bell", () => {
    const every: Record<GameFxEventType, true> = {
      legendarySpawn: true,
      robbed: true,
      robberyEnded: true,
      stealSuccess: true,
      tagged: true,
      lockStarted: true,
      lockEnding: true,
      lockEnded: true,
      incomeTick: true,
      buy: true,
      place: true,
      sell: true,
      grab: true,
      actionRejected: true,
      bellSoon: true,
      bell: true,
      uiClick: true,
    };
    const beats = buildTwoMinutePlaytest();
    expect(new Set(beats.map((beat) => beat.event.type))).toEqual(new Set(Object.keys(every)));
    expect(beats.at(-1)).toMatchObject({ atSec: 120, event: { type: "bell" } });
  });
});
