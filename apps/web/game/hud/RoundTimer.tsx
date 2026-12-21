"use client";

import { formatRoundTimer, getRoundRemainingMs, isRoundTimerUrgent } from "./format";
import styles from "./hud.module.css";

interface RoundTimerProps {
  readonly roundEndsAtMs: number | null;
  readonly nowMs: number;
}

export function RoundTimer({ roundEndsAtMs, nowMs }: RoundTimerProps) {
  const remainingMs = getRoundRemainingMs(roundEndsAtMs, nowMs);
  const display = formatRoundTimer(remainingMs);
  const urgent = isRoundTimerUrgent(remainingMs);

  return (
    <div
      className={urgent ? `${styles.timerBox} ${styles.timerBoxUrgent}` : styles.timerBox}
      role="timer"
      aria-label={`Round time remaining ${display}`}
      data-urgent={urgent ? "true" : "false"}
    >
      <span className={urgent ? `${styles.timerLabel} ${styles.timerLabelUrgent}` : styles.timerLabel}>
        Round
      </span>
      <span
        className={urgent ? `${styles.timerDigits} ${styles.timerDigitsUrgent}` : styles.timerDigits}
        data-testid="hud-round-timer"
      >
        {display}
      </span>
    </div>
  );
}
