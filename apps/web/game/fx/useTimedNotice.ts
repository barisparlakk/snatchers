"use client";

import { useEffect, useRef, useState } from "react";

/** Time a notice stays mounted after it starts leaving, so its fade can finish. */
export const NOTICE_EXIT_MS = 160;
const RESUME_AFTER_HOLD_MS = 2500;

export interface TimedNotice<T> {
  readonly id: number;
  readonly value: T;
  readonly leaving: boolean;
}

export interface TimedNoticeControls<T> {
  readonly show: (value: T, durationMs: number) => void;
  readonly clear: () => void;
  /** Keeps the notice up while the player hovers or focuses it. */
  readonly hold: (held: boolean) => void;
}

/** One message that shows for a while, fades out and unmounts. A new one replaces the old. */
export function useTimedNotice<T>(): readonly [TimedNotice<T> | null, TimedNoticeControls<T>] {
  const [notice, setNotice] = useState<TimedNotice<T> | null>(null);
  const timerRef = useRef<number | null>(null);

  const [controls] = useState<TimedNoticeControls<T>>(() => {
    let nextId = 1;

    const cancel = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const leaveAfter = (durationMs: number) => {
      cancel();
      timerRef.current = window.setTimeout(() => {
        setNotice((current) => (current ? { ...current, leaving: true } : null));
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setNotice(null);
        }, NOTICE_EXIT_MS);
      }, durationMs);
    };

    return {
      show: (value, durationMs) => {
        const id = nextId;
        nextId += 1;
        setNotice({ id, value, leaving: false });
        leaveAfter(durationMs);
      },
      clear: () => {
        cancel();
        setNotice(null);
      },
      hold: (held) => {
        if (!held) {
          leaveAfter(RESUME_AFTER_HOLD_MS);
          return;
        }
        cancel();
        setNotice((current) => (current?.leaving ? { ...current, leaving: false } : current));
      },
    };
  });

  useEffect(() => controls.clear, [controls]);

  return [notice, controls];
}
