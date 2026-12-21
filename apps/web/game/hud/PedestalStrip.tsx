"use client";

import type { CSSProperties } from "react";
import { getBaseColorTheme } from "../render/palette";
import styles from "./hud.module.css";
import type { HudPedestalSlot } from "./types";

const PEDESTAL_COUNT = 6;

interface PedestalStripProps {
  readonly localBaseIndex: number;
  readonly pedestals: readonly HudPedestalSlot[];
}

export function PedestalStrip({ localBaseIndex, pedestals }: PedestalStripProps) {
  const theme = getBaseColorTheme(localBaseIndex);
  const slots: HudPedestalSlot[] = Array.from({ length: PEDESTAL_COUNT }, (_, idx) => {
    return pedestals[idx] ?? { occupied: false, insured: false };
  });

  const occupiedCount = slots.filter((slot) => slot.occupied).length;
  const rackStyle = {
    "--crew-fill": theme.fillHex,
    "--crew-rim": theme.rimHex,
    "--crew-deep": theme.deepHex,
  } as CSSProperties;

  return (
    <section
      className={styles.pedestalRack}
      style={rackStyle}
      aria-label={`Lockup bays, ${occupiedCount} of ${PEDESTAL_COUNT} occupied`}
    >
      <div className={styles.pedestalHeader}>
        <span className={styles.pedestalTitle}>Lockup bays</span>
        <span className={styles.pedestalCount}>
          {occupiedCount}/{PEDESTAL_COUNT}
        </span>
      </div>
      <div className={styles.pedestalSockets} role="list">
        {slots.map((slot, index) => {
          const bayNum = index + 1;
          const label = slot.occupied
            ? `Bay ${bayNum}: ${slot.speciesName ?? "Occupied"}${slot.insured ? ", insured" : ""}`
            : `Bay ${bayNum}: empty`;

          return (
            <div
              key={bayNum}
              role="listitem"
              className={
                slot.occupied
                  ? `${styles.pedestalSocket} ${styles.pedestalOccupied}`
                  : styles.pedestalSocket
              }
              title={label}
              aria-label={label}
              data-occupied={slot.occupied ? "true" : "false"}
              data-insured={slot.insured ? "true" : "false"}
            >
              {slot.occupied && <span className={styles.pedestalCore} aria-hidden="true" />}
              {slot.occupied && slot.insured && (
                <span className={styles.pedestalInsuredBadge} aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
