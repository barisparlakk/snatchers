/**
 * Deterministic shipping-tag barcode and hang-tilt helpers for server-rendered
 * landing components. Mirrors the FNV-1a / xorshift32 algorithm used in
 * `apps/web/game/hud/format.ts` without pulling client or game modules.
 */

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export interface LandingBarcodeBar {
  readonly x: number;
  readonly width: number;
}

export interface LandingTagBarcode {
  readonly viewBoxWidth: number;
  readonly bars: readonly LandingBarcodeBar[];
}

export function hashLandingTagId(id: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

export function deriveLandingBarcode(id: string, barCount = 16): LandingTagBarcode {
  const count = Math.max(6, Math.min(36, Math.trunc(barCount)));
  let state = hashLandingTagId(id || "depot-tag");
  if (state === 0) state = 0x9e3779b9;

  const bars: LandingBarcodeBar[] = [];
  let cursor = 0;

  for (let i = 0; i < count; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const unsigned = state >>> 0;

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

export function deriveLandingTagTilt(id: string, maxDeg = 1.6): number {
  const h = hashLandingTagId(`tilt:${id || "depot-tag"}`);
  const normalized = (h % 1001) / 1000;
  const raw = (normalized * 2 - 1) * maxDeg;
  return Math.round(raw * 100) / 100;
}
