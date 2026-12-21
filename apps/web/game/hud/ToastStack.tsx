"use client";

import { ShippingTag } from "./ShippingTag";
import styles from "./hud.module.css";
import type { HudToast } from "./types";

interface ToastStackProps {
  readonly toasts: readonly HudToast[];
}

export function ToastStack({ toasts }: ToastStackProps) {
  return (
    <div
      className={styles.toastStack}
      aria-live="polite"
      aria-atomic="false"
      aria-label="Depot alerts"
      data-testid="hud-toast-stack"
    >
      {toasts.map((toast) => {
        if (toast.kind === "stolen") {
          return (
            <div key={toast.id} className={styles.toastStolenWrap} data-toast-kind="stolen">
              <ShippingTag id={toast.id} compact barCount={14}>
                <div className={styles.toastStolenRow}>
                  <span className={styles.stolenStamp}>Stolen</span>
                  <span className={styles.toastStolenText}>{toast.text}</span>
                </div>
              </ShippingTag>
            </div>
          );
        }

        const slipClass =
          toast.kind === "steal"
            ? `${styles.toastSlip} ${styles.toastSteal}`
            : styles.toastSlip;

        return (
          <div key={toast.id} className={slipClass} data-toast-kind={toast.kind}>
            {toast.text}
          </div>
        );
      })}
    </div>
  );
}
