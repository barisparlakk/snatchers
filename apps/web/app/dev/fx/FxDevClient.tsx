"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createGameAudioController, type GameAudioController } from "@/game/audio";
import { createFxBus, FxOverlay, type GameFxEvent, type WorldProjector } from "@/game/fx";
import { SettingsPanel, useEffectiveReducedMotion, useSettings } from "@/game/settings";
import styles from "./fxDev.module.css";
import { FxDevStage, STAGE_PEDESTALS, type FxStageStats } from "./FxDevStage";
import {
  buildTwoMinutePlaytest,
  PLAYTEST_DURATION_SEC,
  SAMPLE_EXPLORER_URL,
} from "./playtestScript";

const LOCAL_SEAT = 0;

interface Trigger {
  readonly name: string;
  readonly hint: string;
  readonly events: readonly GameFxEvent[];
}

const RARE_TRIGGERS: readonly Trigger[] = [
  {
    name: "legendarySpawn",
    hint: "Beam, banner, shake, sting",
    events: [{ type: "legendarySpawn", xPx: 960, yPx: 640, speciesName: "Quackazoid" }],
  },
  {
    name: "robbed",
    hint: "Thief off screen, to the right",
    events: [{ type: "robbed", thiefSeat: 1, thiefPosPx: { x: 1700, y: 420 }, value: 480 }],
  },
  {
    name: "robbed, on screen",
    hint: "Thief in view, lower left",
    events: [{ type: "robbed", thiefSeat: 2, thiefPosPx: { x: 840, y: 650 }, value: 1250 }],
  },
  {
    name: "robberyEnded",
    hint: "Alarm and alert stop",
    events: [{ type: "robberyEnded" }],
  },
  {
    name: "tagged, as tagger",
    hint: "Freeze, stamp, trail home",
    events: [
      {
        type: "tagged",
        role: "tagger",
        xPx: 1090,
        yPx: 650,
        returnToPx: STAGE_PEDESTALS[0][0],
      },
    ],
  },
  {
    name: "tagged, as thief",
    hint: "Freeze, stamp, trail home",
    events: [
      { type: "tagged", role: "thief", xPx: 850, yPx: 640, returnToPx: STAGE_PEDESTALS[5][5] },
    ],
  },
  {
    name: "stealSuccess",
    hint: "Confetti and value, no link",
    events: [{ type: "stealSuccess", value: 310 }],
  },
  {
    name: "stealSuccess, with link",
    hint: "Adds the Solana link",
    events: [{ type: "stealSuccess", value: 720, explorerUrl: SAMPLE_EXPLORER_URL }],
  },
  { name: "bell", hint: "Round over, alarm stops", events: [{ type: "bell" }] },
  {
    name: "Everything 3D at once",
    hint: "Worst case for draw calls",
    events: [
      { type: "legendarySpawn", xPx: 960, yPx: 640, speciesName: "Quackazoid" },
      ...STAGE_PEDESTALS.map(
        (pedestalPositionsPx, seat): GameFxEvent => ({
          type: "incomeTick",
          seat,
          amount: 30,
          pedestalPositionsPx,
        }),
      ),
      {
        type: "tagged",
        role: "tagger",
        xPx: 1090,
        yPx: 650,
        returnToPx: STAGE_PEDESTALS[0][0],
      },
    ],
  },
];

const FREQUENT_TRIGGERS: readonly Trigger[] = [
  {
    name: "incomeTick",
    hint: "Your crew",
    events: [{ type: "incomeTick", seat: LOCAL_SEAT, amount: 18 }],
  },
  {
    name: "incomeTick, 36 pedestals",
    hint: "All six crews in one tick",
    events: STAGE_PEDESTALS.map((pedestalPositionsPx, seat) => ({
      type: "incomeTick",
      seat,
      amount: 32,
      pedestalPositionsPx,
    })),
  },
  { name: "buy", hint: "Stamp and ping", events: [{ type: "buy" }] },
  { name: "place", hint: "Crate thunk", events: [{ type: "place" }] },
  { name: "sell", hint: "Register chime", events: [{ type: "sell" }] },
  { name: "grab", hint: "Belt clunk", events: [{ type: "grab" }] },
  { name: "actionRejected", hint: "Double thud", events: [{ type: "actionRejected" }] },
  { name: "uiClick", hint: "Switch tick", events: [{ type: "uiClick" }] },
  {
    name: "lockStarted",
    hint: "Deadbolt",
    events: [{ type: "lockStarted", seat: LOCAL_SEAT }],
  },
  {
    name: "lockEnding",
    hint: "Your door, two pips",
    events: [{ type: "lockEnding", seat: LOCAL_SEAT }],
  },
  {
    name: "lockEnding, rival",
    hint: "Heard from their door",
    events: [{ type: "lockEnding", seat: 1 }],
  },
  { name: "lockEnded", hint: "Bolt release", events: [{ type: "lockEnded", seat: LOCAL_SEAT }] },
];

function formatClock(seconds: number): string {
  const whole = Math.min(PLAYTEST_DURATION_SEC, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function FxDevClient() {
  const [bus] = useState(createFxBus);
  const settings = useSettings();
  const reducedMotion = useEffectiveReducedMotion();

  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<FxDevStage | null>(null);
  const audioRef = useRef<GameAudioController | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [stageFailed, setStageFailed] = useState(false);
  const [musicOn, setMusicOn] = useState(false);
  const [voices, setVoices] = useState(0);
  const [stats, setStats] = useState<FxStageStats>({
    fxDrawCalls: 0,
    peakFxDrawCalls: 0,
    activeCoins: 0,
  });
  const [countdownFrom, setCountdownFrom] = useState(10);
  const [playing, setPlaying] = useState(false);
  const [clockSec, setClockSec] = useState(0);
  const [beat, setBeat] = useState("Plays every event once or more, with music.");

  useEffect(() => {
    const audio = createGameAudioController(bus);
    audio.setLocalSeat(LOCAL_SEAT);
    audio.setListenerPosition({ x: 960, y: 640 });
    audioRef.current = audio;
    const meter = window.setInterval(() => setVoices(audio.engine.getActiveVoiceCount()), 150);
    return () => {
      window.clearInterval(meter);
      audio.dispose();
      audioRef.current = null;
    };
  }, [bus]);

  // Rebuilt when the preference changes, which is fine on a test bench
  useEffect(() => {
    if (!hostRef.current) return;
    try {
      const stage = new FxDevStage(hostRef.current, bus, { reducedMotion, onStats: setStats });
      stageRef.current = stage;
      return () => {
        stage.dispose();
        stageRef.current = null;
      };
    } catch {
      setStageFailed(true);
    }
  }, [bus, reducedMotion]);

  useEffect(() => {
    if (!playing) return;
    const script = buildTwoMinutePlaytest();
    const startMs = performance.now();
    let next = 0;

    const timer = window.setInterval(() => {
      const elapsedSec = (performance.now() - startMs) / 1000;
      setClockSec(elapsedSec);
      while (next < script.length && script[next].atSec <= elapsedSec) {
        const current = script[next];
        next += 1;
        bus.emit(current.event);
        if (current.event.type !== "incomeTick") setBeat(current.label);
      }
      if (next === script.length) {
        setPlaying(false);
        setBeat("Done. That was every event.");
      }
    }, 50);
    return () => window.clearInterval(timer);
  }, [bus, playing]);

  const project = useCallback<WorldProjector>(
    (xPx, yPx) => stageRef.current?.project(xPx, yPx) ?? { x: 0, y: 0, onScreen: false },
    [],
  );

  const setMusic = (on: boolean) => {
    if (on) {
      audioRef.current?.startMusic();
    } else {
      audioRef.current?.stopMusic();
    }
    setMusicOn(on);
  };

  const togglePlaytest = () => {
    if (playing) {
      bus.emit({ type: "robberyEnded" });
      setBeat("Stopped.");
    } else {
      setClockSec(0);
      setMusic(true);
    }
    setPlaying(!playing);
  };

  const renderTriggers = (triggers: readonly Trigger[]) =>
    triggers.map((trigger) => (
      <button
        key={trigger.name}
        type="button"
        className={styles.trigger}
        onClick={() => trigger.events.forEach((event) => bus.emit(event))}
      >
        <span className={styles.triggerName}>{trigger.name}</span>
        <span className={styles.triggerHint}>{trigger.hint}</span>
      </button>
    ));

  return (
    <div className={styles.page}>
      <header className={styles.topBar}>
        <h1 className={styles.heading}>Effects bench</h1>
        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={() => setMusic(!musicOn)}>
            {musicOn ? "Stop music" : "Start music"}
          </button>
          <button
            type="button"
            className={styles.button}
            onClick={() => {
              bus.emit({ type: "uiClick" });
              setSettingsOpen(true);
            }}
            data-testid="open-settings-button"
          >
            Settings
          </button>
        </div>
      </header>

      <main className={styles.workspace}>
        <div className={styles.stageColumn}>
          <div className={styles.stageFrame} data-testid="fx-stage-frame">
            <div ref={hostRef} className={styles.canvasMount} />
            {stageFailed ? (
              <p className={styles.stageError}>
                WebGL could not start, so the 3D effects are off. Sounds and overlays still work.
              </p>
            ) : null}
            <FxOverlay bus={bus} project={project} localSeat={LOCAL_SEAT} />
          </div>

          <div className={styles.playtest}>
            <button
              type="button"
              className={`${styles.button} ${styles.primary}`}
              onClick={togglePlaytest}
              data-testid="playtest-button"
            >
              {playing ? "Stop playtest" : "2-minute playtest"}
            </button>
            <span className={styles.clock}>{formatClock(clockSec)}</span>
            <span className={styles.beat} data-testid="playtest-beat">
              {beat}
            </span>
          </div>

          <dl className={styles.stats}>
            <div>
              <dt>3D effect draw calls</dt>
              <dd data-testid="stat-draw-calls">
                {stats.fxDrawCalls} <small>peak {stats.peakFxDrawCalls}, limit 4</small>
              </dd>
            </div>
            <div>
              <dt>Coins</dt>
              <dd>{stats.activeCoins}</dd>
            </div>
            <div>
              <dt>Voices</dt>
              <dd>
                {voices} <small>limit 16</small>
              </dd>
            </div>
            <div>
              <dt>Sound</dt>
              <dd>{settings.muted ? "Muted" : "On"}</dd>
            </div>
          </dl>
        </div>

        <div className={styles.controls}>
          <section aria-labelledby="fx-rare">
            <h2 id="fx-rare" className={styles.groupHeading}>
              Rare events
            </h2>
            <div className={styles.triggerGrid}>
              {renderTriggers(RARE_TRIGGERS)}
              <button
                type="button"
                className={styles.trigger}
                onClick={() => {
                  bus.emit({ type: "bellSoon", secondsLeft: countdownFrom });
                  setCountdownFrom(countdownFrom > 1 ? countdownFrom - 1 : 10);
                }}
              >
                <span className={styles.triggerName}>bellSoon</span>
                <span className={styles.triggerHint}>Next second: {countdownFrom}</span>
              </button>
            </div>
          </section>
          <section aria-labelledby="fx-frequent">
            <h2 id="fx-frequent" className={styles.groupHeading}>
              Frequent events
            </h2>
            <div className={styles.triggerGrid}>{renderTriggers(FREQUENT_TRIGGERS)}</div>
          </section>
        </div>
      </main>

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onUiClick={() => bus.emit({ type: "uiClick" })}
      />
    </div>
  );
}
