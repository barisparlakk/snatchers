"use client";

import { useEffect, useState } from "react";
import live from "./live.module.css";

/** Long enough that a normal wait never shows the note. */
export const SLOW_AFTER_MS = 8_000;

/** A second line for a step that takes longer than usual. Mount a new one for every step. */
export function SlowNote({ text }: { readonly text: string }) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setIsSlow(true), SLOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return isSlow ? <p className={live.slowNote}>{text}</p> : null;
}
