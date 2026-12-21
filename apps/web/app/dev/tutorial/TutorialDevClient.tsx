"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ARENA_CONTRACT, PEDESTALS_PER_BASE } from "shared";
import { Hud, Minimap, useMockHud, type MinimapPlayer } from "@/game/hud";
import { InputState } from "@/game/input/inputState";
import { DEPOT_COLORS, getBaseColorTheme } from "@/game/render/palette";
import { TouchControls } from "@/game/touch";
import {
  TutorialOverlay,
  type ProjectedPoint,
  type TutorialInputMode,
  type TutorialObservation,
  type TutorialState,
  type TutorialWorldContext,
} from "@/game/tutorial";
import { MOVE_THRESHOLD_PX } from "@/game/tutorial/tutorialMachine";
import styles from "./tutorialDev.module.css";

type CarryingMode = null | "bought" | "stolen";
type CameraPreset = "overview" | "zoomed";

const LOCAL_BASE_INDEX = 0;
const BASE_TIME_MS = 1_000_000;
const BELT_CREATURES_PX = [-160, 120].map((offset) => ({
  x: ARENA_CONTRACT.belt.spawnPx.x + offset,
  y: ARENA_CONTRACT.belt.spawnPx.y,
}));

interface DevControlsState {
  readonly elapsedOffsetMs: number;
  readonly distanceMovedPx: number;
  readonly carrying: CarryingMode;
  readonly ownedCount: number;
  readonly stolenCount: number;
  readonly insideOwnBase: boolean;
  readonly beingRobbed: boolean;
  readonly roundRunning: boolean;
  readonly inputMode: TutorialInputMode;
  readonly cameraPreset: CameraPreset;
  readonly showHud: boolean;
  readonly dockOpen: boolean;
  /** Respect and write the real once-per-browser flag (?storage=1). */
  readonly useStorage: boolean;
}

const INITIAL_DEV_STATE: DevControlsState = {
  elapsedOffsetMs: 0,
  distanceMovedPx: 0,
  carrying: null,
  ownedCount: 0,
  stolenCount: 0,
  insideOwnBase: false,
  beingRobbed: false,
  roundRunning: true,
  inputMode: "keyboard",
  cameraPreset: "overview",
  showHud: true,
  dockOpen: true,
  useStorage: false,
};

export function TutorialDevClient() {
  const inputState = useMemo(() => new InputState(), []);
  const { model: hudModel, onLock } = useMockHud(true);

  const [dev, setDev] = useState<DevControlsState>(INITIAL_DEV_STATE);
  const [liveTickMs, setLiveTickMs] = useState<number>(0);
  const [replayNonce, setReplayNonce] = useState<number>(0);
  const [viewport, setViewport] = useState<{ readonly w: number; readonly h: number }>({
    w: 1280,
    h: 800,
  });
  const [tutorialState, setTutorialState] = useState<TutorialState | null>(null);

  // Sync viewport size and read optional query overrides (?mode=touch&controls=0&camera=zoomed&storage=1)
  useEffect(() => {
    if (typeof window === "undefined") return;

    const syncViewport = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);

    const params = new URLSearchParams(window.location.search);
    const modeParam = params.get("mode");
    const controlsParam = params.get("controls");
    const cameraParam = params.get("camera");

    setDev((prev) => ({
      ...prev,
      inputMode:
        modeParam === "touch" || modeParam === "keyboard"
          ? modeParam
          : window.matchMedia("(pointer: coarse)").matches
            ? "touch"
            : prev.inputMode,
      dockOpen: controlsParam === "0" ? false : prev.dockOpen,
      cameraPreset: cameraParam === "zoomed" ? "zoomed" : prev.cameraPreset,
      useStorage: params.get("storage") === "1",
    }));

    return () => {
      window.removeEventListener("resize", syncViewport);
    };
  }, []);

  // Subtle 250ms clock tick while round is running so idle shrink / 6s dismiss run live too.
  useEffect(() => {
    if (!dev.roundRunning) return;
    const timer = window.setInterval(() => {
      setLiveTickMs((prev) => prev + 250);
    }, 250);
    return () => window.clearInterval(timer);
  }, [dev.roundRunning]);

  const observation = useMemo<TutorialObservation>(
    () => ({
      nowMs: BASE_TIME_MS + liveTickMs + dev.elapsedOffsetMs,
      distanceMovedPx: dev.distanceMovedPx,
      carrying: dev.carrying,
      ownedCount: dev.ownedCount,
      stolenCount: dev.stolenCount,
      insideOwnBase: dev.insideOwnBase,
      beingRobbed: dev.beingRobbed,
      roundRunning: dev.roundRunning,
    }),
    [
      liveTickMs,
      dev.elapsedOffsetMs,
      dev.distanceMovedPx,
      dev.carrying,
      dev.ownedCount,
      dev.stolenCount,
      dev.insideOwnBase,
      dev.beingRobbed,
      dev.roundRunning,
    ],
  );

  // Move fake player marker smoothly as distanceMovedPx or insideOwnBase changes.
  const playerPx = useMemo(() => {
    const ownBase = ARENA_CONTRACT.bases[LOCAL_BASE_INDEX];
    if (dev.insideOwnBase) {
      return {
        x: ownBase.spawn.x,
        y: ownBase.spawn.y,
      };
    }
    const clampedDist = Math.min(300, Math.max(0, dev.distanceMovedPx));
    return {
      x: 520 + clampedDist * 1.15,
      y: 480 + Math.min(130, clampedDist * 0.42),
    };
  }, [dev.distanceMovedPx, dev.insideOwnBase]);

  const basesSnapshot = useMemo(
    () =>
      ARENA_CONTRACT.bases.map((base) => {
        if (base.index === LOCAL_BASE_INDEX) {
          const occupied: number[] = [];
          for (let i = 0; i < Math.min(PEDESTALS_PER_BASE, dev.ownedCount); i += 1) {
            occupied.push(i);
          }
          return {
            baseIndex: base.index,
            active: true,
            locked: hudModel?.lock.state === "active",
            occupiedPedestals: occupied,
          };
        }
        return {
          baseIndex: base.index,
          active: true,
          locked: base.index === 1 || base.index === 3,
          occupiedPedestals: base.index === 2 || base.index === 4 ? [0, 1] : [0],
        };
      }),
    [dev.ownedCount, hudModel?.lock.state],
  );

  const worldContext = useMemo<TutorialWorldContext>(
    () => ({
      playerPx,
      localBaseIndex: LOCAL_BASE_INDEX,
      bases: basesSnapshot,
    }),
    [playerPx, basesSnapshot],
  );

  // Fake camera transform matching the SVG backdrop viewBox so project(xPx, yPx) aligns 1:1.
  const cameraViewBox = useMemo(() => {
    if (dev.cameraPreset === "zoomed") {
      const viewW = 640;
      const viewH = Math.round((viewW * viewport.h) / Math.max(1, viewport.w));
      const x = Math.max(0, Math.min(ARENA_CONTRACT.widthPx - viewW, playerPx.x - viewW / 2));
      const y = Math.max(0, Math.min(ARENA_CONTRACT.heightPx - viewH, playerPx.y - viewH / 2));
      return { x, y, w: viewW, h: viewH };
    }
    return {
      x: 0,
      y: 0,
      w: ARENA_CONTRACT.widthPx,
      h: ARENA_CONTRACT.heightPx,
    };
  }, [dev.cameraPreset, viewport.w, viewport.h, playerPx.x, playerPx.y]);

  const projectWorldToViewport = useCallback(
    (xPx: number, yPx: number): ProjectedPoint => {
      const scale = Math.min(
        viewport.w / cameraViewBox.w,
        viewport.h / cameraViewBox.h,
      );
      const renderedW = cameraViewBox.w * scale;
      const renderedH = cameraViewBox.h * scale;
      const offsetX = (viewport.w - renderedW) / 2;
      const offsetY = (viewport.h - renderedH) / 2;

      return {
        x: offsetX + (xPx - cameraViewBox.x) * scale,
        y: offsetY + (yPx - cameraViewBox.y) * scale,
      };
    },
    [viewport.w, viewport.h, cameraViewBox],
  );

  const minimapPlayers = useMemo<readonly MinimapPlayer[]>(
    () => [
      {
        id: "local-dev",
        baseIndex: LOCAL_BASE_INDEX,
        x: playerPx.x,
        y: playerPx.y,
        isLocal: true,
        carrying: dev.carrying !== null,
      },
      {
        id: "rival-2",
        baseIndex: 2,
        x: 1360,
        y: 440,
        isLocal: false,
      },
      {
        id: "rival-4",
        baseIndex: 4,
        x: 960,
        y: 880,
        isLocal: false,
      },
    ],
    [playerPx.x, playerPx.y, dev.carrying],
  );

  const minimapBases = useMemo(
    () => basesSnapshot.map((b) => ({ baseIndex: b.baseIndex, locked: b.locked })),
    [basesSnapshot],
  );

  const handleReset = useCallback(() => {
    setLiveTickMs(0);
    setDev((prev) => ({
      ...INITIAL_DEV_STATE,
      inputMode: prev.inputMode,
      cameraPreset: prev.cameraPreset,
      showHud: prev.showHud,
      dockOpen: prev.dockOpen,
      useStorage: prev.useStorage,
    }));
    setReplayNonce((n) => n + 1);
  }, []);

  const localTheme = getBaseColorTheme(LOCAL_BASE_INDEX);

  return (
    <main className={styles.stage} aria-label="Tutorial overlay dev harness">
      {/* Fake night-depot arena backdrop aligned to ARENA_CONTRACT */}
      <div className={styles.arenaBackdrop} aria-hidden="true">
        <svg
          className={styles.arenaSvg}
          viewBox={`${cameraViewBox.x} ${cameraViewBox.y} ${cameraViewBox.w} ${cameraViewBox.h}`}
          preserveAspectRatio="xMidYMid meet"
        >
          {/* Yard asphalt */}
          <rect
            x={0}
            y={0}
            width={ARENA_CONTRACT.widthPx}
            height={ARENA_CONTRACT.heightPx}
            fill={DEPOT_COLORS.asphaltHex}
          />

          {/* Plaza painted lines */}
          <rect
            x={ARENA_CONTRACT.plaza.pxRect.x}
            y={ARENA_CONTRACT.plaza.pxRect.y}
            width={ARENA_CONTRACT.plaza.pxRect.w}
            height={ARENA_CONTRACT.plaza.pxRect.h}
            fill="none"
            stroke={DEPOT_COLORS.yardLineHex}
            strokeWidth={4}
            strokeDasharray="18 12"
          />

          {/* Sodium-lit conveyor belt */}
          <rect
            x={ARENA_CONTRACT.belt.pxRect.x}
            y={ARENA_CONTRACT.belt.pxRect.y}
            width={ARENA_CONTRACT.belt.pxRect.w}
            height={ARENA_CONTRACT.belt.pxRect.h}
            fill={DEPOT_COLORS.inkHex}
            stroke={DEPOT_COLORS.sodiumHex}
            strokeWidth={5}
            rx={6}
          />
          {BELT_CREATURES_PX.map((pos, idx) => (
            <g key={idx}>
              <circle
                cx={pos.x}
                cy={pos.y}
                r={18}
                fill={DEPOT_COLORS.tagPaperHex}
                stroke={DEPOT_COLORS.tagInkHex}
                strokeWidth={4}
              />
              <circle cx={pos.x} cy={pos.y} r={6} fill={DEPOT_COLORS.sodiumHex} />
            </g>
          ))}

          {/* Six crew lockups */}
          {ARENA_CONTRACT.bases.map((base) => {
            const theme = getBaseColorTheme(base.index);
            const snap = basesSnapshot[base.index];
            const occupiedSet = new Set(snap?.occupiedPedestals ?? []);
            const isLocal = base.index === LOCAL_BASE_INDEX;
            return (
              <g key={base.index}>
                <rect
                  x={base.pxRect.x}
                  y={base.pxRect.y}
                  width={base.pxRect.w}
                  height={base.pxRect.h}
                  fill={DEPOT_COLORS.panelHex}
                  stroke={theme.rimHex}
                  strokeWidth={isLocal ? 6 : 3}
                />
                <rect
                  x={base.interiorPxRect.x}
                  y={base.interiorPxRect.y}
                  width={base.interiorPxRect.w}
                  height={base.interiorPxRect.h}
                  fill={DEPOT_COLORS.inkHex}
                  fillOpacity={0.55}
                />
                {/* Door threshold */}
                <line
                  x1={base.door.line.x1}
                  y1={base.door.line.y1}
                  x2={base.door.line.x2}
                  y2={base.door.line.y2}
                  stroke={snap?.locked ? DEPOT_COLORS.sodiumHex : theme.rimHex}
                  strokeWidth={snap?.locked ? 12 : 6}
                />
                {/* Pedestals */}
                {base.pedestals.map((ped) => {
                  const occupied = occupiedSet.has(ped.index);
                  return (
                    <rect
                      key={ped.index}
                      x={ped.px.x - 14}
                      y={ped.px.y - 14}
                      width={28}
                      height={28}
                      rx={4}
                      fill={occupied ? theme.fillHex : DEPOT_COLORS.asphaltHex}
                      stroke={occupied ? theme.rimHex : DEPOT_COLORS.yardLineHex}
                      strokeWidth={3}
                    />
                  );
                })}
              </g>
            );
          })}

          {/* Fake local player marker */}
          <g>
            <circle
              cx={playerPx.x}
              cy={playerPx.y}
              r={22}
              fill={localTheme.fillHex}
              stroke={DEPOT_COLORS.chalkHex}
              strokeWidth={5}
            />
            {dev.carrying ? (
              <circle
                cx={playerPx.x}
                cy={playerPx.y - 26}
                r={12}
                fill={
                  dev.carrying === "stolen"
                    ? DEPOT_COLORS.alarmHex
                    : DEPOT_COLORS.sodiumHex
                }
                stroke={DEPOT_COLORS.inkHex}
                strokeWidth={3}
              />
            ) : null}
          </g>
        </svg>
      </div>

      {/* Simulated robbery alert banner when beingRobbed is toggled ON */}
      {dev.beingRobbed ? (
        <div
          className={styles.robberyBanner}
          role="alert"
          data-testid="dev-robbery-alert"
        >
          <span className={styles.robberyStamp}>ALARM</span>
          <span>Rival inside your base! Tag them to recover your creature.</span>
        </div>
      ) : null}

      {/* Real HUD + Minimap + optional TouchControls to verify clearance live */}
      {dev.showHud && hudModel ? (
        <>
          <Hud model={hudModel} onLock={onLock} tagId="dev-tutorial" />
          <Minimap
            arena={ARENA_CONTRACT}
            players={minimapPlayers}
            bases={minimapBases}
            localBaseIndex={LOCAL_BASE_INDEX}
          />
        </>
      ) : null}

      {dev.inputMode === "touch" ? (
        <TouchControls inputState={inputState} forceVisible />
      ) : null}

      {/* The tutorial overlay under test */}
      <TutorialOverlay
        observation={observation}
        world={worldContext}
        project={projectWorldToViewport}
        inputMode={dev.inputMode}
        key={dev.useStorage ? "stored" : "always"}
        ignoreStorage={!dev.useStorage}
        replayNonce={replayNonce}
        onStateChange={setTutorialState}
      />

      {/* Toggle button when control dock is collapsed */}
      {!dev.dockOpen ? (
        <button
          type="button"
          className={styles.dockOpenButton}
          onClick={() => setDev((prev) => ({ ...prev, dockOpen: true }))}
          data-testid="dev-controls-open"
        >
          Controls
        </button>
      ) : (
        <section
          className={styles.dock}
          aria-label="Tutorial observation controls"
          data-testid="dev-controls-dock"
        >
          <header className={styles.dockHeader}>
            <div className={styles.dockTitleRow}>
              <h1 className={styles.dockTitle}>Tutorial harness</h1>
              <span className={styles.statusChip} data-testid="dev-state-summary">
                {tutorialState
                  ? `${tutorialState.status} / ${tutorialState.step}${tutorialState.compact ? " (compact)" : ""}${tutorialState.sidelined ? " (sidelined)" : ""}`
                  : "active / move"}
              </span>
            </div>
            <div className={styles.dockHeaderActions}>
              <button
                type="button"
                className={styles.actionButtonPrimary}
                onClick={handleReset}
                data-testid="dev-reset-button"
              >
                Reset
              </button>
              <button
                type="button"
                className={styles.actionButton}
                onClick={() => setDev((prev) => ({ ...prev, dockOpen: false }))}
                data-testid="dev-controls-close"
              >
                Hide
              </button>
            </div>
          </header>

          <div className={styles.dockBody}>
            {/* Input mode & camera row */}
            <div className={styles.controlGroup}>
              <span className={styles.fieldLabel}>Input</span>
              <div className={styles.segmentRow} role="group" aria-label="Input mode">
                <button
                  type="button"
                  className={
                    dev.inputMode === "keyboard"
                      ? `${styles.segmentBtn} ${styles.segmentBtnActive}`
                      : styles.segmentBtn
                  }
                  onClick={() => setDev((prev) => ({ ...prev, inputMode: "keyboard" }))}
                  aria-pressed={dev.inputMode === "keyboard"}
                  data-testid="dev-mode-keyboard"
                >
                  Keyboard
                </button>
                <button
                  type="button"
                  className={
                    dev.inputMode === "touch"
                      ? `${styles.segmentBtn} ${styles.segmentBtnActive}`
                      : styles.segmentBtn
                  }
                  onClick={() => setDev((prev) => ({ ...prev, inputMode: "touch" }))}
                  aria-pressed={dev.inputMode === "touch"}
                  data-testid="dev-mode-touch"
                >
                  Touch
                </button>
              </div>
            </div>

            {/* Distance moved slider */}
            <div className={styles.controlGroup}>
              <label className={styles.sliderLabel} htmlFor="dev-distance-slider">
                <span>Distance moved</span>
                <span className={styles.numericReadout}>{dev.distanceMovedPx} px</span>
              </label>
              <div className={styles.sliderRow}>
                <input
                  id="dev-distance-slider"
                  type="range"
                  min={0}
                  max={300}
                  step={4}
                  value={dev.distanceMovedPx}
                  onChange={(e) =>
                    setDev((prev) => ({
                      ...prev,
                      distanceMovedPx: Number(e.target.value),
                    }))
                  }
                  className={styles.slider}
                  data-testid="dev-distance-slider"
                />
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={() =>
                    setDev((prev) => ({
                      ...prev,
                      distanceMovedPx: Math.min(300, prev.distanceMovedPx + MOVE_THRESHOLD_PX),
                    }))
                  }
                  data-testid="dev-add-distance"
                >
                  +{MOVE_THRESHOLD_PX}px
                </button>
              </div>
            </div>

            {/* Carrying state */}
            <div className={styles.controlGroup}>
              <span className={styles.fieldLabel}>Carrying</span>
              <div className={styles.segmentRow} role="group" aria-label="Carrying state">
                {(
                  [
                    { value: null, label: "None" },
                    { value: "bought", label: "Bought" },
                    { value: "stolen", label: "Stolen" },
                  ] as const
                ).map((item) => {
                  const active = dev.carrying === item.value;
                  return (
                    <button
                      key={item.label}
                      type="button"
                      className={
                        active
                          ? `${styles.segmentBtn} ${styles.segmentBtnActive}`
                          : styles.segmentBtn
                      }
                      onClick={() => setDev((prev) => ({ ...prev, carrying: item.value }))}
                      aria-pressed={active}
                      data-testid={`dev-carrying-${item.label.toLowerCase()}`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Owned & stolen counts */}
            <div className={styles.dualRow}>
              <div className={styles.controlGroup}>
                <label className={styles.sliderLabel} htmlFor="dev-owned-slider">
                  <span>Owned</span>
                  <span className={styles.numericReadout}>
                    {dev.ownedCount}/{PEDESTALS_PER_BASE}
                  </span>
                </label>
                <input
                  id="dev-owned-slider"
                  type="range"
                  min={0}
                  max={PEDESTALS_PER_BASE}
                  step={1}
                  value={dev.ownedCount}
                  onChange={(e) =>
                    setDev((prev) => ({
                      ...prev,
                      ownedCount: Number(e.target.value),
                    }))
                  }
                  className={styles.slider}
                  data-testid="dev-owned-slider"
                />
              </div>

              <div className={styles.controlGroup}>
                <label className={styles.sliderLabel} htmlFor="dev-stolen-slider">
                  <span>Stolen</span>
                  <span className={styles.numericReadout}>{dev.stolenCount}</span>
                </label>
                <input
                  id="dev-stolen-slider"
                  type="range"
                  min={0}
                  max={3}
                  step={1}
                  value={dev.stolenCount}
                  onChange={(e) =>
                    setDev((prev) => ({
                      ...prev,
                      stolenCount: Number(e.target.value),
                    }))
                  }
                  className={styles.slider}
                  data-testid="dev-stolen-slider"
                />
              </div>
            </div>

            {/* Event toggles */}
            <div className={styles.toggleGrid}>
              <button
                type="button"
                className={
                  dev.insideOwnBase
                    ? `${styles.toggleBtn} ${styles.toggleBtnActive}`
                    : styles.toggleBtn
                }
                onClick={() =>
                  setDev((prev) => ({ ...prev, insideOwnBase: !prev.insideOwnBase }))
                }
                aria-pressed={dev.insideOwnBase}
                data-testid="dev-toggle-home"
              >
                Own base: {dev.insideOwnBase ? "In" : "Out"}
              </button>

              <button
                type="button"
                className={
                  dev.beingRobbed
                    ? `${styles.toggleBtn} ${styles.toggleBtnAlarm}`
                    : styles.toggleBtn
                }
                onClick={() =>
                  setDev((prev) => ({ ...prev, beingRobbed: !prev.beingRobbed }))
                }
                aria-pressed={dev.beingRobbed}
                data-testid="dev-toggle-robbed"
              >
                Robbed: {dev.beingRobbed ? "Yes" : "No"}
              </button>

              <button
                type="button"
                className={
                  dev.roundRunning
                    ? `${styles.toggleBtn} ${styles.toggleBtnActive}`
                    : `${styles.toggleBtn} ${styles.toggleBtnAlarm}`
                }
                onClick={() =>
                  setDev((prev) => ({ ...prev, roundRunning: !prev.roundRunning }))
                }
                aria-pressed={dev.roundRunning}
                data-testid="dev-toggle-round"
              >
                Round: {dev.roundRunning ? "Live" : "Bell"}
              </button>

              <button
                type="button"
                className={
                  dev.cameraPreset === "zoomed"
                    ? `${styles.toggleBtn} ${styles.toggleBtnActive}`
                    : styles.toggleBtn
                }
                onClick={() =>
                  setDev((prev) => ({
                    ...prev,
                    cameraPreset: prev.cameraPreset === "overview" ? "zoomed" : "overview",
                  }))
                }
                aria-pressed={dev.cameraPreset === "zoomed"}
                data-testid="dev-toggle-camera"
              >
                View: {dev.cameraPreset === "zoomed" ? "Edge arrow" : "Arena"}
              </button>
            </div>

            {/* Time jump & HUD preview */}
            <div className={styles.footerActions}>
              <button
                type="button"
                className={styles.miniBtn}
                onClick={() =>
                  setDev((prev) => ({
                    ...prev,
                    elapsedOffsetMs: prev.elapsedOffsetMs + 6_000,
                  }))
                }
                data-testid="dev-jump-6s"
              >
                +6 s
              </button>
              <button
                type="button"
                className={styles.miniBtn}
                onClick={() =>
                  setDev((prev) => ({
                    ...prev,
                    elapsedOffsetMs: prev.elapsedOffsetMs + 12_000,
                  }))
                }
                data-testid="dev-jump-12s"
              >
                +12 s idle
              </button>
              <button
                type="button"
                className={styles.miniBtn}
                onClick={() => setDev((prev) => ({ ...prev, showHud: !prev.showHud }))}
                aria-pressed={dev.showHud}
                data-testid="dev-toggle-hud"
              >
                HUD: {dev.showHud ? "On" : "Off"}
              </button>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
