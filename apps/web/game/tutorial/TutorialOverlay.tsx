"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { deriveTagTiltDeg } from "../hud/format";
import { isTypingTarget } from "../input/keymap";
import { getStepCopy, type TutorialInputMode } from "./controls";
import { computeHudRegions, computeTutorialCardLayout } from "./layout";
import { markTutorialDismissed, replayTutorial, shouldShowTutorial } from "./storage";
import { resolveTutorialTarget, type TutorialWorldContext, type WorldProjector } from "./targets";
import { TutorialControlGlyph } from "./TutorialControlGlyph";
import { TutorialTargetPointer } from "./TutorialTargetPointer";
import {
  TUTORIAL_STEPS,
  createTutorialState,
  isTutorialCardVisible,
  isTutorialFinished,
  skipTutorial,
  stepTutorial,
  type TutorialObservation,
  type TutorialState,
} from "./tutorialMachine";
import styles from "./tutorial.module.css";

export interface TutorialOverlayProps {
  /** Send a new object several times a second while the round runs; it drives the timers. */
  readonly observation: TutorialObservation;
  /** Needed, together with `project`, for the arrow to the belt, pedestal or rival base. */
  readonly world?: TutorialWorldContext | null;
  /** World pixels to viewport CSS pixels. Called every animation frame. */
  readonly project?: WorldProjector;
  /** Follows the same media query as the touch controls when left out. */
  readonly inputMode?: TutorialInputMode;
  /** Show it whether or not this browser has seen it, and save nothing. */
  readonly ignoreStorage?: boolean;
  /** Change this value to run the tutorial again. */
  readonly replayNonce?: number;
  readonly onStateChange?: (state: TutorialState) => void;
}

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const sync = () => setCoarse(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return coarse;
}

function useViewport(): { readonly w: number; readonly h: number } {
  const [viewport, setViewport] = useState({ w: 1280, h: 800 });
  useEffect(() => {
    const sync = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  return viewport;
}

export function TutorialOverlay({
  observation,
  world,
  project,
  inputMode,
  ignoreStorage = false,
  replayNonce = 0,
  onStateChange,
}: TutorialOverlayProps) {
  const coarsePointer = useCoarsePointer();
  const viewport = useViewport();
  const mode: TutorialInputMode = inputMode ?? (coarsePointer ? "touch" : "keyboard");

  // Off until the browser's record has been read, so a returning player never sees a flash.
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<TutorialState>(() => createTutorialState());
  const [announcement, setAnnouncement] = useState("");

  const handledReplayRef = useRef(replayNonce);
  const announcedIdRef = useRef(0);
  const onStateChangeRef = useRef(onStateChange);

  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  });

  useEffect(() => {
    setEnabled(ignoreStorage || shouldShowTutorial());
  }, [ignoreStorage]);

  useEffect(() => {
    if (replayNonce === handledReplayRef.current) return;
    handledReplayRef.current = replayNonce;
    announcedIdRef.current = 0;
    if (!ignoreStorage) replayTutorial();
    setEnabled(true);
    setState(createTutorialState(observation));
  }, [replayNonce, ignoreStorage, observation]);

  useEffect(() => {
    if (enabled) setState((current) => stepTutorial(current, observation));
  }, [enabled, observation]);

  useEffect(() => {
    if (enabled) onStateChangeRef.current?.(state);
  }, [enabled, state]);

  const finished = isTutorialFinished(state);
  const skipped = state.status === "skipped";
  useEffect(() => {
    if (enabled && finished && !ignoreStorage) markTutorialDismissed(skipped ? "skipped" : "seen");
  }, [enabled, finished, skipped, ignoreStorage]);

  const visible = enabled && isTutorialCardVisible(state);
  const skip = useCallback(() => setState(skipTutorial), []);

  // Listens without preventing or stopping the event, and gives way to an open dialog.
  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isTypingTarget(event.target)) return;
      skip();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [visible, skip]);

  const copy = getStepCopy(state.step, mode, observation.insideOwnBase);

  // A step reached during a robbery is announced once the alert is over.
  useEffect(() => {
    if (!visible || state.announcementId === announcedIdRef.current) return;
    announcedIdRef.current = state.announcementId;
    setAnnouncement(copy.announcement);
  }, [visible, state.announcementId, copy.announcement]);

  const layout = useMemo(
    () => computeTutorialCardLayout(viewport.w, viewport.h, state.compact),
    [viewport, state.compact],
  );
  const obstacles = useMemo(
    () => [
      layout.rect,
      ...computeHudRegions(viewport.w, viewport.h, mode === "touch")
        .filter((region) => region.drawn)
        .map((region) => region.rect),
    ],
    [layout, viewport, mode],
  );

  if (!enabled || state.status !== "active") return null;

  // Space tags a thief in the game, so keep it from reaching the arena while Skip has focus.
  const handleSkipKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.code !== "Space") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) skip();
  };

  const target = visible && world && project ? resolveTutorialTarget(state.step, world) : null;
  const stepLabel = `${state.stepIndex + 1}/${TUTORIAL_STEPS.length}`;

  return (
    <div className={styles.layer} data-testid="tutorial-overlay">
      <div className={styles.srOnly} role="status" data-testid="tutorial-announcement">
        {announcement}
      </div>

      {target && project ? (
        <TutorialTargetPointer
          target={target}
          project={project}
          viewport={viewport}
          obstacles={obstacles}
        />
      ) : null}

      <aside
        className={styles.card}
        style={
          {
            left: layout.rect.x,
            top: layout.rect.y,
            width: layout.rect.w,
            "--tutorial-tilt": `${deriveTagTiltDeg(`tutorial-${state.step}`, 0.6)}deg`,
          } as CSSProperties
        }
        aria-label="Tutorial"
        data-testid="tutorial-card"
        data-step={state.step}
        data-arrangement={layout.arrangement}
        data-compact={state.compact}
        data-sidelined={state.sidelined}
      >
        <div className={styles.tag}>
          <span className={styles.eyelet} aria-hidden="true" />

          <div className={styles.control}>
            <TutorialControlGlyph control={copy.control} />
          </div>

          {state.compact ? (
            <p className={styles.line}>{copy.hint}</p>
          ) : (
            <>
              <p className={styles.heading}>
                <span className={styles.title}>{copy.title}</span>
                <span
                  key={stepLabel}
                  className={styles.stamp}
                  role="img"
                  aria-label={`Step ${state.stepIndex + 1} of ${TUTORIAL_STEPS.length}`}
                >
                  {stepLabel}
                </span>
              </p>
              <div className={styles.text}>
                <p className={styles.line}>{copy.line}</p>
                {layout.showDetail ? <p className={styles.detail}>{copy.detail}</p> : null}
              </div>
            </>
          )}

          <button
            type="button"
            className={styles.skip}
            onClick={skip}
            onKeyDown={handleSkipKeyDown}
            aria-label="Skip tutorial"
            aria-keyshortcuts="Escape"
            data-testid="tutorial-skip"
          >
            Skip
            {mode === "keyboard" ? (
              <span className={styles.skipKey} aria-hidden="true">
                Esc
              </span>
            ) : null}
          </button>

          <div className={styles.progress} aria-hidden="true">
            {TUTORIAL_STEPS.map((step, index) => (
              <span
                key={step}
                className={styles.segment}
                data-reached={index <= state.stepIndex}
              />
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
