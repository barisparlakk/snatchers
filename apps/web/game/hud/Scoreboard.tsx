"use client";

import { useEffect, useId, useState, type CSSProperties } from "react";
import { getBaseColorTheme } from "../render/palette";
import { formatCash } from "./format";
import styles from "./hud.module.css";
import type { HudScoreboardRow } from "./types";

/** Portrait phones, and phones held sideways, where the open list would cover Grab and Tag. */
const COMPACT_MEDIA_QUERY = "(max-width: 640px), (max-height: 480px)";

interface ScoreboardProps {
  readonly rows: readonly HudScoreboardRow[];
}

export function Scoreboard({ rows }: ScoreboardProps) {
  const listId = useId();
  const [open, setOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return !window.matchMedia(COMPACT_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia(COMPACT_MEDIA_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      setOpen(!event.matches);
    };
    mql.addEventListener("change", onChange);
    return () => {
      mql.removeEventListener("change", onChange);
    };
  }, []);

  return (
    <section
      className={open ? styles.scoreboard : `${styles.scoreboard} ${styles.scoreboardCollapsed}`}
      aria-label="Crew standings"
    >
      <button
        type="button"
        className={styles.scoreboardToggle}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-controls={listId}
        data-testid="hud-scoreboard-toggle"
      >
        <span>Standings</span>
        <svg
          className={
            open
              ? `${styles.scoreboardChevron} ${styles.scoreboardChevronOpen}`
              : styles.scoreboardChevron
          }
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M3 5L7 9L11 5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="square"
          />
        </svg>
      </button>

      {open && (
        <ol id={listId} className={styles.scoreboardList} data-testid="hud-scoreboard-list">
          {rows.slice(0, 6).map((row) => {
            const theme = getBaseColorTheme(row.baseIndex);
            const rowStyle = {
              "--crew-fill": theme.fillHex,
              "--crew-rim": theme.rimHex,
            } as CSSProperties;

            return (
              <li
                key={row.baseIndex}
                className={
                  row.isLocal
                    ? `${styles.scoreboardRow} ${styles.scoreboardRowLocal}`
                    : styles.scoreboardRow
                }
                style={rowStyle}
                aria-current={row.isLocal ? "true" : undefined}
              >
                <span className={styles.crewChip} aria-hidden="true" />
                <span className={styles.crewName}>
                  {row.name}
                  {row.isLocal ? " (You)" : ""}
                </span>
                <span className={styles.crewWorth}>{formatCash(row.netWorthMilli)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
