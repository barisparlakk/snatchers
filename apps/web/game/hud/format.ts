import { TAG_SPEC } from "../render/palette";

const URGENT_ROUND_THRESHOLD_MS = 30_000;

function formatIntegerWithCommas(absInt: number): string {
  const digits = Math.trunc(Math.abs(absInt)).toString();
  let result = "";
  for (let i = 0; i < digits.length; i += 1) {
    const remaining = digits.length - i;
    if (i > 0 && remaining % 3 === 0) {
      result += ",";
    }
    result += digits[i];
  }
  return result;
}

/**
 * Formats milli-cash as whole currency units with thousands separators (no "$" prefix).
 * Truncates toward zero so players never see unbanked fractional cash as spendable.
 */
export function formatCash(cashMilli: number): string {
  if (!Number.isFinite(cashMilli)) return "0";
  const sign = cashMilli < 0 ? "-" : "";
  const whole = Math.trunc(Math.abs(cashMilli) / 1000);
  return `${sign}${formatIntegerWithCommas(whole)}`;
}

/**
 * Formats milli-cash income per second as "+X/s", including one decimal place
 * when the rounded tenth is non-zero (e.g. "+18/s", "+142.5/s").
 */
export function formatIncome(incomeMilliPerSec: number): string {
  if (!Number.isFinite(incomeMilliPerSec)) return "+0/s";
  const sign = incomeMilliPerSec < 0 ? "-" : "+";
  const tenths = Math.round((Math.abs(incomeMilliPerSec) / 1000) * 10);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const formattedWhole = formatIntegerWithCommas(whole);
  return frac === 0
    ? `${sign}${formattedWhole}/s`
    : `${sign}${formattedWhole}.${frac}/s`;
}

/**
 * Computes remaining milliseconds until round end (clamped at 0) or null if no timer.
 */
export function getRoundRemainingMs(
  roundEndsAtMs: number | null,
  nowMs: number,
): number | null {
  if (roundEndsAtMs === null || !Number.isFinite(roundEndsAtMs) || !Number.isFinite(nowMs)) {
    return null;
  }
  return Math.max(0, roundEndsAtMs - nowMs);
}

/**
 * Formats remaining round time as MM:SS, rounding partial seconds up so "00:00"
 * appears only once the clock reaches zero.
 */
export function formatRoundTimer(remainingMs: number | null): string {
  if (remainingMs === null || !Number.isFinite(remainingMs)) {
    return "--:--";
  }
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function isRoundTimerUrgent(remainingMs: number | null): boolean {
  if (remainingMs === null || !Number.isFinite(remainingMs)) return false;
  return remainingMs < URGENT_ROUND_THRESHOLD_MS;
}

/**
 * Formats short lock countdown durations (e.g. "14s", "0.8s").
 */
export function formatLockCountdown(remainingMs: number): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "0s";
  if (remainingMs < 1000) {
    return `${(remainingMs / 1000).toFixed(1)}s`;
  }
  return `${Math.ceil(remainingMs / 1000)}s`;
}

/**
 * Deterministic 32-bit FNV-1a hash used to derive shipping-tag barcodes and tilt
 * from real IDs without randomness.
 */
export function hashTagId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface BarcodeBar {
  readonly x: number;
  readonly width: number;
}

export interface TagBarcode {
  readonly viewBoxWidth: number;
  readonly bars: readonly BarcodeBar[];
}

/**
 * Builds a deterministic barcode strip (bar x-positions and widths in SVG user units)
 * from a real identifier string.
 */
export function deriveTagBarcode(id: string, barCount = 18): TagBarcode {
  const count = Math.max(6, Math.min(32, Math.trunc(barCount)));
  let state = hashTagId(id || "depot-tag");
  if (state === 0) state = 0x9e3779b9;

  const bars: BarcodeBar[] = [];
  let cursor = 0;

  for (let i = 0; i < count; i += 1) {
    // xorshift32 step for crisp deterministic bit distribution
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const unsigned = state >>> 0;

    // Guard rails on first and last bar for authentic freight barcode framing
    const isGuard = i === 0 || i === count - 1;
    const width = isGuard ? 2 : 1 + (unsigned % 3);
    const gap = isGuard ? 2 : 1 + ((unsigned >>> 3) % 2);

    bars.push({ x: cursor, width });
    cursor += width + gap;
  }

  return {
    viewBoxWidth: Math.max(1, cursor - 1),
    bars,
  };
}

/**
 * Deterministic subtle tag hang angle clamped within +/- TAG_SPEC.maxTiltDeg.
 */
export function deriveTagTiltDeg(id: string, maxDeg = Math.min(2.2, TAG_SPEC.maxTiltDeg)): number {
  const h = hashTagId(id || "depot-tag");
  const normalized = (h % 1001) / 1000; // 0..1
  const raw = (normalized * 2 - 1) * maxDeg;
  return Math.round(raw * 100) / 100;
}
