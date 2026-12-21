"use client";

import { useEffect } from "react";
import { CashTag } from "./CashTag";
import { DoorLockButton } from "./DoorLockButton";
import { PedestalStrip } from "./PedestalStrip";
import { RoundTimer } from "./RoundTimer";
import { Scoreboard } from "./Scoreboard";
import { ToastStack } from "./ToastStack";
import styles from "./hud.module.css";
import type { HudViewModel } from "./types";

export interface HudProps {
  readonly model: HudViewModel;
  readonly onLock?: () => void;
  /** Real room or match identifier used to derive the cash shipping-tag barcode. */
  readonly tagId?: string;
}

export function Hud({ model, onLock, tagId }: HudProps) {
  useEffect(() => {
    if (typeof window === "undefined") return;

    // Preserve native browser Tab focus traversal across HUD controls even when
    // Phaser attaches a window-level keydown-TAB listener during mock mode.
    const preserveTabTraversal = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        event.stopPropagation();
      }
    };

    window.addEventListener("keydown", preserveTabTraversal, true);
    return () => {
      window.removeEventListener("keydown", preserveTabTraversal, true);
    };
  }, []);

  const cashTagId = tagId ? `${tagId}-base-${model.localBaseIndex}` : `base-${model.localBaseIndex}`;

  return (
    <section className={styles.overlay} aria-label="Game status" data-testid="depot-hud">
      <div className={styles.topLeftSlot}>
        <CashTag
          cashMilli={model.cashMilli}
          incomeMilliPerSec={model.incomeMilliPerSec}
          tagId={cashTagId}
        />
        <ToastStack toasts={model.toasts} />
      </div>

      <div className={styles.topCenterSlot}>
        <RoundTimer roundEndsAtMs={model.roundEndsAtMs} nowMs={model.nowMs} />
      </div>

      <div className={styles.rightSlot}>
        <Scoreboard rows={model.scoreboard} />
      </div>

      <div className={styles.bottomLeftSlot}>
        <PedestalStrip
          localBaseIndex={model.localBaseIndex}
          pedestals={model.pedestals}
        />
      </div>

      <div className={styles.bottomCenterSlot}>
        <DoorLockButton lock={model.lock} onLock={onLock} />
      </div>
    </section>
  );
}
