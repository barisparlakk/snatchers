export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly onScreen: boolean;
}

/** Maps a world position in px to CSS px inside the overlay. */
export type WorldProjector = (xPx: number, yPx: number) => ProjectedPoint;

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface EdgeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export type ArrowEdge = "top" | "right" | "bottom" | "left" | "inside";

export interface EdgeArrowPlacement {
  readonly x: number;
  readonly y: number;
  /** Direction angle in degrees for CSS `rotate(...)` (0 = right, 90 = down, -90 = up). */
  readonly angleDeg: number;
  readonly edge: ArrowEdge;
  readonly offScreen: boolean;
}

const EPSILON = 1e-6;
/** How far above an on-screen thief the marker floats. */
const HOVER_ABOVE_TARGET_PX = 46;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function safeInset(value: number, sizePx: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, Math.max(0, sizePx / 2 - 1));
}

/** Room at the top for the HUD and, on phones, the robbery alert under it (live.module.css). */
function resolveArrowTop({ width, height }: ViewportSize): number {
  if (height >= 340 && height <= 500) return 134;
  if (width <= 640 && height > 500) return height <= 700 ? 264 : 302;
  return Math.min(156, height * 0.3);
}

/** Insets that keep the marker clear of the HUD rows and shrink on short screens. */
export function resolveArrowInsets(viewport: ViewportSize): EdgeInsets {
  return {
    top: resolveArrowTop(viewport),
    right: 58,
    bottom: Math.min(96, viewport.height * 0.18),
    left: 58,
  };
}

/**
 * Places the marker that points at the thief.
 *
 * - Thief visible inside the inset box: the marker floats above them, pointing down.
 * - Otherwise a ray from the viewport centre towards the thief is cut at the inset box
 *   and the marker sits there, turned towards the thief.
 */
export function computeEdgeArrow(
  projected: ProjectedPoint,
  viewport: ViewportSize,
  insets: number | EdgeInsets = 58,
): EdgeArrowPlacement {
  const width = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1;
  const height = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 1;
  const box =
    typeof insets === "number"
      ? { top: insets, right: insets, bottom: insets, left: insets }
      : insets;

  const minX = safeInset(box.left, width);
  const maxX = width - safeInset(box.right, width);
  const minY = safeInset(box.top, height);
  const maxY = height - safeInset(box.bottom, height);
  const cx = width / 2;
  const cy = height / 2;

  const finite = Number.isFinite(projected.x) && Number.isFinite(projected.y);
  const targetX = finite ? projected.x : cx;
  const targetY = finite ? projected.y : cy;

  if (
    finite &&
    projected.onScreen &&
    targetX >= minX &&
    targetX <= maxX &&
    targetY >= minY &&
    targetY <= maxY
  ) {
    return {
      x: round2(targetX),
      y: round2(clamp(targetY - HOVER_ABOVE_TARGET_PX, minY, maxY)),
      angleDeg: 90,
      edge: "inside",
      offScreen: false,
    };
  }

  let dx = targetX - cx;
  let dy = targetY - cy;
  if (Math.hypot(dx, dy) < EPSILON) {
    // No usable direction: point up rather than nowhere
    dx = 0;
    dy = -1;
  }

  const reachX = dx > 0 ? maxX - cx : cx - minX;
  const reachY = dy > 0 ? maxY - cy : cy - minY;
  const tx = Math.abs(dx) > EPSILON ? reachX / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(dy) > EPSILON ? reachY / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(tx, ty);

  let edge: ArrowEdge;
  if (tx <= ty) {
    edge = dx >= 0 ? "right" : "left";
  } else {
    edge = dy >= 0 ? "bottom" : "top";
  }

  return {
    x: round2(clamp(cx + dx * scale, minX, maxX)),
    y: round2(clamp(cy + dy * scale, minY, maxY)),
    angleDeg: round2((Math.atan2(dy, dx) * 180) / Math.PI),
    edge,
    offScreen: true,
  };
}
