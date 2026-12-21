"use client";

import type { CSSProperties, ReactNode } from "react";
import { deriveTagBarcode, deriveTagTiltDeg } from "./format";
import styles from "./hud.module.css";

interface ShippingTagProps {
  /** Real deterministic identifier used to derive barcode bars and subtle hang tilt. */
  readonly id: string;
  readonly children: ReactNode;
  readonly compact?: boolean;
  readonly showString?: boolean;
  readonly barCount?: number;
  readonly className?: string;
}

export function ShippingTag({
  id,
  children,
  compact = false,
  showString = false,
  barCount = 18,
  className,
}: ShippingTagProps) {
  const barcode = deriveTagBarcode(id, barCount);
  const tiltDeg = deriveTagTiltDeg(id, compact ? 1.4 : 2.0);
  const frameStyle = { "--tag-tilt": `${tiltDeg}deg` } as CSSProperties;

  return (
    <div
      className={className ? `${styles.tagFrame} ${className}` : styles.tagFrame}
      style={frameStyle}
      data-tag-id={id}
    >
      {showString && <span className={styles.tagString} aria-hidden="true" />}
      <div className={compact ? `${styles.tagBody} ${styles.tagBodyCompact}` : styles.tagBody}>
        <span className={styles.tagEyelet} aria-hidden="true" />
        {children}
        <svg
          className={compact ? `${styles.tagBarcode} ${styles.tagBarcodeCompact}` : styles.tagBarcode}
          viewBox={`0 0 ${barcode.viewBoxWidth} 10`}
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
              height={10}
              fill="currentColor"
            />
          ))}
        </svg>
      </div>
    </div>
  );
}
