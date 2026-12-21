"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { deriveLandingBarcode, deriveLandingTagTilt } from "./barcode";
import {
  CREATURE_SHEET_PATH,
  LEFT_BELT_CREATURES,
  RIGHT_BELT_CREATURES,
  type BeltCreatureEntry,
} from "./creaturesAtlas";
import styles from "./landing.module.css";

const LOOP_DURATION_SEC = 12;

function getSpriteStyle(entry: BeltCreatureEntry): CSSProperties {
  const cols = entry.sheetW / entry.frameW;
  const rows = entry.sheetH / entry.frameH;
  const maxX = Math.max(1, entry.sheetW - entry.frameW);
  const maxY = Math.max(1, entry.sheetH - entry.frameH);
  const posX = (entry.frameX / maxX) * 100;
  const posY = (entry.frameY / maxY) * 100;

  return {
    backgroundImage: `url(${CREATURE_SHEET_PATH})`,
    backgroundSize: `${cols * 100}% ${rows * 100}%`,
    backgroundPosition: `${posX}% ${posY}%`,
  };
}

function getRiderStyle(entry: BeltCreatureEntry): CSSProperties {
  // Alternate spawns between left and right arms just like the depot crank.
  const armPhaseOffsetSec = entry.arm === "right" ? LOOP_DURATION_SEC / 6 : 0;
  const delayDesktopSec = -(entry.slotIndex * (LOOP_DURATION_SEC / 3) + armPhaseOffsetSec);
  const delayPairSec = -(entry.slotIndex * (LOOP_DURATION_SEC / 2) + (entry.arm === "right" ? LOOP_DURATION_SEC / 4 : 0));

  // Static resting offsets used under prefers-reduced-motion.
  const desktopRestStops = [4, 37, 70];
  const tabletRestStops = [10, 56, 80];
  const mobileRestStops = [14, 62, 82];
  const sign = entry.arm === "left" ? -1 : 1;

  return {
    "--rider-delay": `${delayDesktopSec}s`,
    "--rider-delay-pair": `${delayPairSec}s`,
    "--rider-duration": `${LOOP_DURATION_SEC}s`,
    "--rest-x": `${sign * desktopRestStops[entry.slotIndex]}%`,
    "--rest-x-tablet": `${sign * tabletRestStops[entry.slotIndex]}%`,
    "--rest-x-mobile": `${sign * mobileRestStops[entry.slotIndex]}%`,
  } as CSSProperties;
}

function BeltRider({ entry }: { readonly entry: BeltCreatureEntry }) {
  const barcode = deriveLandingBarcode(`belt-${entry.key}`, 10);
  const tiltDeg = deriveLandingTagTilt(entry.key, 1.8);
  const tagStyle = { "--tag-tilt": `${tiltDeg}deg` } as CSSProperties;

  return (
    <div
      className={
        entry.arm === "left"
          ? `${styles.beltRiderTrack} ${styles.beltRiderLeft}`
          : `${styles.beltRiderTrack} ${styles.beltRiderRight}`
      }
      data-slot={entry.slotIndex}
      style={getRiderStyle(entry)}
    >
      <div className={styles.beltRiderUnit}>
        <div className={styles.miniTag} style={tagStyle}>
          <span className={styles.miniTagEyelet} aria-hidden="true" />
          <div className={styles.miniTagRow}>
            <span className={styles.miniTagName}>{entry.name}</span>
            <span className={styles.miniTagPrice}>{entry.basePrice}</span>
          </div>
          <svg
            className={styles.miniTagBarcode}
            viewBox={`0 0 ${barcode.viewBoxWidth} 6`}
            preserveAspectRatio="none"
            aria-hidden="true"
            focusable="false"
          >
            {barcode.bars.map((bar) => (
              <rect
                key={bar.x}
                x={bar.x}
                y={0}
                width={bar.width}
                height={6}
                fill="currentColor"
              />
            ))}
          </svg>
        </div>

        <div className={styles.creatureSprite} style={getSpriteStyle(entry)} aria-hidden="true" />
      </div>
    </div>
  );
}

function BeltChevrons({ direction }: { readonly direction: "left" | "right" }) {
  const chevrons = Array.from({ length: 16 }, (_, index) => index);
  return (
    <div
      className={
        direction === "left"
          ? `${styles.chevronStrip} ${styles.chevronStripLeft}`
          : `${styles.chevronStrip} ${styles.chevronStripRight}`
      }
      aria-hidden="true"
    >
      <div className={styles.chevronTrack}>
        {chevrons.map((index) => (
          <svg
            key={index}
            className={styles.chevronGlyph}
            viewBox="0 0 18 24"
            width="18"
            height="24"
            fill="none"
          >
            {direction === "right" ? (
              <path
                d="M4 3L13 12L4 21"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="square"
              />
            ) : (
              <path
                d="M14 3L5 12L14 21"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="square"
              />
            )}
          </svg>
        ))}
      </div>
    </div>
  );
}

export function HeroBelt() {
  const stageRef = useRef<HTMLElement | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const node = stageRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries[0];
        if (!first) return;
        setPaused(!first.isIntersecting);
      },
      { threshold: 0.05 },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <figure
      ref={stageRef}
      className={styles.beltStage}
      data-paused={paused ? "true" : "false"}
      aria-label="Depot conveyor belt spawning creatures out of the centre hatch to both sides with their base price shipping tags"
    >
      <div className={styles.beltDeck}>
        <div className={styles.beltRailTop} aria-hidden="true" />

        <div className={styles.beltAssembly}>
          <div className={`${styles.chuteHood} ${styles.chuteLeft}`} aria-hidden="true">
            <span className={styles.chuteTrim} />
          </div>

          <div className={styles.beltArm}>
            <div className={styles.beltSurface}>
              <BeltChevrons direction="left" />
            </div>
            <div className={styles.beltRidersLayer}>
              {LEFT_BELT_CREATURES.map((entry) => (
                <BeltRider key={entry.key} entry={entry} />
              ))}
            </div>
          </div>

          <div className={styles.centerHatch} aria-hidden="true">
            <div className={styles.hatchCap}>
              <svg
                className={styles.hatchStripes}
                viewBox="0 0 88 12"
                preserveAspectRatio="none"
                focusable="false"
              >
                <rect width="88" height="12" fill="#17162b" />
                <polygon points="0,12 10,0 20,0 10,12" fill="#ffb23f" />
                <polygon points="22,12 32,0 42,0 32,12" fill="#ffb23f" />
                <polygon points="44,12 54,0 64,0 54,12" fill="#ffb23f" />
                <polygon points="66,12 76,0 86,0 76,12" fill="#ffb23f" />
              </svg>
            </div>
            <div className={styles.hatchBody}>
              <span className={styles.hatchDoorLeft} />
              <span className={styles.hatchSeam} />
              <span className={styles.hatchDoorRight} />
            </div>
          </div>

          <div className={styles.beltArm}>
            <div className={styles.beltSurface}>
              <BeltChevrons direction="right" />
            </div>
            <div className={styles.beltRidersLayer}>
              {RIGHT_BELT_CREATURES.map((entry) => (
                <BeltRider key={entry.key} entry={entry} />
              ))}
            </div>
          </div>

          <div className={`${styles.chuteHood} ${styles.chuteRight}`} aria-hidden="true">
            <span className={styles.chuteTrim} />
          </div>
        </div>

        <div className={styles.beltRailBottom} aria-hidden="true">
          <div className={styles.rollerRow}>
            {Array.from({ length: 18 }, (_, index) => (
              <span key={index} className={styles.rollerStud} />
            ))}
          </div>
        </div>
      </div>

      <figcaption className={styles.srOnly}>
        Creatures rolling out of the centre hatch: Pebblehog (20), Cactopus (80), Bananaut (260),
        Toastrat (30), Couchbear (150), and Quackazoid (600).
      </figcaption>
    </figure>
  );
}
