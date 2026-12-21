"use client";

import { formatLockCountdown } from "./format";
import styles from "./hud.module.css";
import type { HudLockStatus } from "./types";

interface DoorLockButtonProps {
  readonly lock: HudLockStatus;
  readonly onLock?: () => void;
}

export function DoorLockButton({ lock, onLock }: DoorLockButtonProps) {
  const isReady = lock.state === "ready";
  const isActive = lock.state === "active";
  const isRecharging = lock.state === "recharging";

  const stateClass = isReady
    ? styles.lockReady
    : isActive
      ? styles.lockActive
      : styles.lockRecharging;

  const countdown = formatLockCountdown(lock.remainingMs);

  let labelText = "Lock door";
  let ariaLabel = "Lock base door, shortcut Q";
  if (isActive) {
    labelText = "Locked";
    ariaLabel = `Base door locked, ${countdown} remaining`;
  } else if (isRecharging) {
    labelText = "Recharging";
    ariaLabel = `Door lock recharging, ${countdown} remaining`;
  }

  let progressPct = 0;
  if (!isReady && lock.totalMs && lock.totalMs > 0) {
    const ratio = Math.max(0, Math.min(1, lock.remainingMs / lock.totalMs));
    progressPct = isActive ? ratio * 100 : (1 - ratio) * 100;
  }

  const handleClick = () => {
    if (!isReady) return;
    onLock?.();
  };

  return (
    <button
      type="button"
      className={`${styles.lockButton} ${stateClass}`}
      onClick={handleClick}
      aria-disabled={!isReady}
      aria-label={ariaLabel}
      data-lock-state={lock.state}
      data-testid="hud-lock-button"
    >
      <kbd className={styles.lockKeyCap} aria-hidden="true">
        Q
      </kbd>
      <span className={styles.lockText}>{labelText}</span>
      {!isReady && <span className={styles.lockTimer}>{countdown}</span>}
      {!isReady && (
        <span className={styles.lockProgressTrack} aria-hidden="true">
          <span
            className={
              isRecharging
                ? `${styles.lockProgressFill} ${styles.lockProgressFillRecharging}`
                : styles.lockProgressFill
            }
            style={{ width: `${progressPct.toFixed(1)}%` }}
          />
        </span>
      )}
    </button>
  );
}
