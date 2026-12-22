"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { deriveTagBarcode, formatCash } from "../hud/format";
import { getBaseColorTheme } from "../render/palette";
import { useEffectiveReducedMotion } from "../settings/store";
import { computeEdgeArrow, resolveArrowInsets, type WorldProjector } from "./arrowMath";
import { ConfettiBurst } from "./confetti";
import type { FxBus, GameFxEvent, WorldPointPx } from "./events";
import styles from "./FxOverlay.module.css";
import { useTimedNotice, type TimedNotice } from "./useTimedNotice";

const STEAL_MS = 4200;
/** The link needs time to be read, reached and pressed. */
const STEAL_WITH_LINK_MS = 9000;
const TAGGED_MS = 1500;
const LEGENDARY_MS = 3400;
const BELL_MS = 2800;
const COUNTDOWN_TICK_MS = 1200;
const COUNTDOWN_FROM_SEC = 10;

interface Robbery {
  readonly thiefSeat: number;
  readonly value: number;
}

interface StealNotice {
  readonly value: number;
  readonly explorerUrl: string | null;
}

interface TaggedNotice {
  readonly role: "tagger" | "thief";
  readonly x: number;
  readonly y: number;
}

/** Accepts only a full https URL, so a placeholder can never become a link. */
export function isValidExplorerUrl(url: string | undefined): url is string {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, max), Math.max(min, value));
}

function crewName(seat: number): string {
  return `${getBaseColorTheme(seat).name} crew`;
}

function noticeClass(base: string, notice: TimedNotice<unknown>): string {
  return notice.leaving ? `${base} ${styles.leaving}` : base;
}

export interface FxOverlayProps {
  readonly bus: FxBus;
  readonly project: WorldProjector;
  /** Seat of the local player; makes door messages say "your door". */
  readonly localSeat?: number | null;
  /** Overrides the player's setting and the system preference. */
  readonly reducedMotion?: boolean;
  readonly className?: string;
}

/** Screen-space effects. Put it inside the positioned element that holds the arena. */
export function FxOverlay({
  bus,
  project,
  localSeat = null,
  reducedMotion: reducedMotionProp,
  className,
}: FxOverlayProps) {
  const preferredReducedMotion = useEffectiveReducedMotion();
  const reducedMotion = reducedMotionProp ?? preferredReducedMotion;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const arrowRef = useRef<HTMLDivElement | null>(null);
  const arrowGlyphRef = useRef<HTMLSpanElement | null>(null);
  const confettiRef = useRef<ConfettiBurst | null>(null);
  const thiefPosRef = useRef<WorldPointPx>({ x: 0, y: 0 });
  const latestRef = useRef({ project, localSeat, reducedMotion });

  const [robbery, setRobbery] = useState<Robbery | null>(null);
  const [steal, stealControls] = useTimedNotice<StealNotice>();
  const [tagged, taggedControls] = useTimedNotice<TaggedNotice>();
  const [legendary, legendaryControls] = useTimedNotice<string>();
  const [countdown, countdownControls] = useTimedNotice<number>();
  const [bell, bellControls] = useTimedNotice<true>();
  const [slip, slipControls] = useTimedNotice<string>();

  useEffect(() => {
    latestRef.current = { project, localSeat, reducedMotion };
  }, [project, localSeat, reducedMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const confetti = new ConfettiBurst(canvas);
    confettiRef.current = confetti;
    return () => {
      confetti.clear();
      confettiRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (reducedMotion) confettiRef.current?.clear();
  }, [reducedMotion]);

  useEffect(() => {
    const handleEvent = (event: GameFxEvent) => {
      switch (event.type) {
        case "robbed":
          thiefPosRef.current = event.thiefPosPx;
          // Position updates move the marker without re-rendering the overlay
          setRobbery((current) =>
            current && current.thiefSeat === event.thiefSeat && current.value === event.value
              ? current
              : { thiefSeat: event.thiefSeat, value: event.value },
          );
          break;
        case "robberyEnded":
          setRobbery(null);
          break;
        case "stealSuccess": {
          const explorerUrl = isValidExplorerUrl(event.explorerUrl) ? event.explorerUrl : null;
          stealControls.show(
            { value: event.value, explorerUrl },
            explorerUrl ? STEAL_WITH_LINK_MS : STEAL_MS,
          );
          if (!latestRef.current.reducedMotion) confettiRef.current?.burst();
          break;
        }
        case "tagged": {
          const root = rootRef.current;
          const width = root?.clientWidth ?? 0;
          const height = root?.clientHeight ?? 0;
          const point = latestRef.current.project(event.xPx, event.yPx);
          taggedControls.show(
            {
              role: event.role,
              x: clamp(point.onScreen ? point.x : width / 2, 124, width - 124),
              y: clamp(point.onScreen ? point.y - 30 : height / 2, 72, height - 72),
            },
            TAGGED_MS,
          );
          break;
        }
        case "legendarySpawn":
          legendaryControls.show(event.speciesName, LEGENDARY_MS);
          break;
        case "bellSoon": {
          const seconds = Math.ceil(event.secondsLeft);
          if (seconds >= 1 && seconds <= COUNTDOWN_FROM_SEC) {
            countdownControls.show(seconds, COUNTDOWN_TICK_MS);
          }
          break;
        }
        case "bell":
          setRobbery(null);
          countdownControls.clear();
          slipControls.clear();
          bellControls.show(true, BELL_MS);
          break;
        case "lockEnding":
          slipControls.show(
            event.seat === latestRef.current.localSeat
              ? "Your door is about to unlock"
              : `${crewName(event.seat)}: door about to unlock`,
            1800,
          );
          break;
        case "actionRejected":
          slipControls.show("You can't do that right now", 1200);
          break;
        default:
          // Frequent events are heard and seen in 3D; they never touch this layer.
          break;
      }
    };
    return bus.subscribe(handleEvent);
  }, [
    bus,
    stealControls,
    taggedControls,
    legendaryControls,
    countdownControls,
    bellControls,
    slipControls,
  ]);

  // Follow the thief by writing transforms directly, one frame loop per robbery
  useEffect(() => {
    if (!robbery) return;
    let rafId = 0;
    const update = () => {
      const root = rootRef.current;
      const arrow = arrowRef.current;
      const glyph = arrowGlyphRef.current;
      if (root && arrow && glyph) {
        const viewport = { width: root.clientWidth, height: root.clientHeight };
        const target = thiefPosRef.current;
        const placement = computeEdgeArrow(
          latestRef.current.project(target.x, target.y),
          viewport,
          resolveArrowInsets(viewport),
        );
        arrow.style.transform = `translate3d(${placement.x}px, ${placement.y}px, 0) translate(-50%, -50%)`;
        arrow.dataset.edge = placement.edge;
        glyph.style.transform = `rotate(${placement.angleDeg}deg)`;
      }
      rafId = window.requestAnimationFrame(update);
    };
    update();
    return () => window.cancelAnimationFrame(rafId);
  }, [robbery]);

  const stealUrl = steal?.value.explorerUrl ?? null;
  const barcode = useMemo(() => (stealUrl ? deriveTagBarcode(stealUrl) : null), [stealUrl]);

  return (
    <div
      ref={rootRef}
      className={[styles.overlay, reducedMotion ? styles.reducedMotion : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      aria-live="polite"
      data-testid="fx-overlay"
      data-reduced-motion={reducedMotion ? "true" : "false"}
    >
      <canvas ref={canvasRef} className={styles.confettiCanvas} aria-hidden="true" />

      {robbery ? (
        <>
          <div className={styles.robberyFrame} aria-hidden="true" data-testid="fx-robbery-frame" />
          <div
            ref={arrowRef}
            className={styles.thiefArrow}
            aria-hidden="true"
            data-testid="fx-thief-arrow"
          >
            <span ref={arrowGlyphRef} className={styles.thiefArrowGlyph}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M2 8H12M8 3.5L12.5 8L8 12.5" stroke="currentColor" strokeWidth="2.6" />
              </svg>
            </span>
            <span
              className={styles.thiefCrewPip}
              style={{ backgroundColor: getBaseColorTheme(robbery.thiefSeat).rimHex }}
            />
            Thief
          </div>
        </>
      ) : null}

      <div className={styles.stack}>
        {countdown && !bell ? (
          <div
            className={noticeClass(styles.countdown, countdown)}
            data-testid="fx-bell-countdown"
          >
            <span className={styles.srOnly}>Less than ten seconds left in the shift</span>
            <span aria-hidden="true">Shift ends in</span>
            <span key={countdown.id} className={styles.countdownDigits} aria-hidden="true">
              {countdown.value}
            </span>
          </div>
        ) : null}

        {bell ? (
          <div className={noticeClass(styles.bell, bell)} data-testid="fx-bell-final">
            <span className={styles.bellTitle}>Shift over</span>
            <span className={styles.bellDetail}>Counting what every crew is worth</span>
          </div>
        ) : null}

        {robbery ? (
          <div className={styles.robberyAlert} role="alert" data-testid="fx-robbery-alert">
            <svg width="22" height="20" viewBox="0 0 22 20" fill="none" aria-hidden="true">
              <path d="M11 2L20 18H2L11 2Z" stroke="currentColor" strokeWidth="2.2" />
              <path d="M11 7.5V12.5M11 14.2V16" stroke="currentColor" strokeWidth="2.2" />
            </svg>
            <span className={styles.robberyText}>
              <strong className={styles.robberyHeadline}>You&apos;re being robbed</strong>
              <span className={styles.robberyDetail}>
                {crewName(robbery.thiefSeat)} has a creature worth{" "}
                {formatCash(robbery.value * 1000)}. Tag them before they get home.
              </span>
            </span>
          </div>
        ) : null}

        {legendary ? (
          <div
            key={legendary.id}
            className={noticeClass(styles.legendary, legendary)}
            data-testid="fx-legendary-banner"
          >
            <span className={styles.legendaryName}>{legendary.value}</span>
            <span className={styles.legendaryDetail}>Legendary, on the belt now</span>
          </div>
        ) : null}

        {steal ? (
          <div
            key={steal.id}
            className={noticeClass(styles.tag, steal)}
            onPointerEnter={() => stealControls.hold(true)}
            onPointerLeave={() => stealControls.hold(false)}
            onFocus={() => stealControls.hold(true)}
            onBlur={() => stealControls.hold(false)}
            data-testid="fx-steal-success"
          >
            <span className={styles.tagEyelet} aria-hidden="true" />
            <div className={styles.stealRow}>
              <span className={styles.stamp}>Stolen!</span>
              <span className={styles.stealValue}>+{formatCash(steal.value.value * 1000)}</span>
            </div>
            {stealUrl ? (
              <a
                href={stealUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.explorerLink}
                data-testid="fx-explorer-link"
              >
                Stolen! View on Solana
              </a>
            ) : null}
            {barcode ? (
              <svg
                className={styles.tagBarcode}
                viewBox={`0 0 ${barcode.viewBoxWidth} 10`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {barcode.bars.map((bar) => (
                  <rect key={bar.x} x={bar.x} width={bar.width} height={10} fill="currentColor" />
                ))}
              </svg>
            ) : null}
          </div>
        ) : null}
      </div>

      {tagged ? (
        <div
          key={tagged.id}
          className={styles.taggedAnchor}
          style={{ left: tagged.value.x, top: tagged.value.y }}
          data-testid="fx-tagged-stamp"
        >
          <div className={noticeClass(`${styles.tag} ${styles.taggedTag}`, tagged)}>
            <span className={styles.tagEyelet} aria-hidden="true" />
            <span className={styles.stamp}>TAGGED!</span>
            <span className={styles.tagText}>
              {tagged.value.role === "tagger"
                ? "Your creature is back home"
                : "You're stunned for a moment"}
            </span>
          </div>
        </div>
      ) : null}

      {/* Keyed by text: repeats extend the slip instead of replaying its entrance */}
      {slip ? (
        <div
          key={slip.value}
          className={noticeClass(styles.slip, slip)}
          data-testid="fx-status-slip"
        >
          {slip.value}
        </div>
      ) : null}
    </div>
  );
}
