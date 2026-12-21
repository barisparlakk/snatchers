import { ARENA_CONTRACT, type ArenaContract, type ArenaPx } from "shared";
import { rectsOverlap, type LayoutRect } from "./layout";
import type { TutorialStep } from "./tutorialMachine";

export interface TutorialBaseSnapshot {
  readonly baseIndex: number;
  /** False for an empty seat. */
  readonly active: boolean;
  readonly locked: boolean;
  /** Pedestals holding a creature. Leave out when unknown. */
  readonly occupiedPedestals?: readonly number[];
}

export interface TutorialWorldContext {
  readonly playerPx: ArenaPx;
  readonly localBaseIndex: number;
  /** Bases missing from this list are never pointed at as rivals. */
  readonly bases: readonly TutorialBaseSnapshot[];
}

export interface TutorialTarget extends ArenaPx {
  readonly kind: "belt" | "pedestal" | "rival-base";
  readonly label: string;
}

/** Viewport position in CSS pixels. `onScreen: false` forces the edge arrow. */
export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly onScreen?: boolean;
}

export type WorldProjector = (xPx: number, yPx: number) => ProjectedPoint | null;

export interface TargetPlacement {
  /** `marker` sits on the target; `edge` is an arrow at the rim of the clear area. */
  readonly mode: "marker" | "edge";
  readonly x: number;
  readonly y: number;
  /** Arrow direction in radians: 0 points right, PI / 2 points down. */
  readonly angleRad: number;
}

function nearest<T>(from: ArenaPx, items: readonly T[], position: (item: T) => ArenaPx): T | null {
  let best: T | null = null;
  let bestDistance = Infinity;
  for (const item of items) {
    const point = position(item);
    const distance = Math.hypot(point.x - from.x, point.y - from.y);
    if (distance < bestDistance) {
      best = item;
      bestDistance = distance;
    }
  }
  return best;
}

function contains(rect: LayoutRect, point: ArenaPx): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.w &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.h
  );
}

/** World position to point at for a step, or `null` when there is nothing useful to show. */
export function resolveTutorialTarget(
  step: TutorialStep,
  context: TutorialWorldContext,
  arena: ArenaContract = ARENA_CONTRACT,
): TutorialTarget | null {
  const { playerPx, localBaseIndex, bases } = context;

  switch (step) {
    case "move":
      return null;

    case "buy": {
      const { startPx, endPx } = arena.belt;
      const minX = Math.min(startPx.x, endPx.x);
      const maxX = Math.max(startPx.x, endPx.x);
      return {
        kind: "belt",
        label: "Belt",
        x: Math.min(maxX, Math.max(minX, playerPx.x)),
        y: arena.belt.spawnPx.y,
      };
    }

    case "place": {
      const base = arena.bases.find((candidate) => candidate.index === localBaseIndex);
      if (!base) return null;
      const occupied = bases.find((b) => b.baseIndex === localBaseIndex)?.occupiedPedestals ?? [];
      const free = nearest(
        playerPx,
        base.pedestals.filter((pedestal) => !occupied.includes(pedestal.index)),
        (pedestal) => pedestal.px,
      );
      // With every pedestal full, the kiosk is where one can be sold to make room.
      return free
        ? { kind: "pedestal", label: "Free pedestal", x: free.px.x, y: free.px.y }
        : { kind: "pedestal", label: "Your base", x: base.kiosk.x, y: base.kiosk.y };
    }

    case "steal": {
      const candidates = bases.flatMap((snapshot) => {
        const base = arena.bases.find((b) => b.index === snapshot.baseIndex);
        const nothingToTake = snapshot.occupiedPedestals?.length === 0;
        if (
          !base ||
          base.index === localBaseIndex ||
          !snapshot.active ||
          snapshot.locked ||
          nothingToTake
        ) {
          return [];
        }

        const loot = contains(base.interiorPxRect, playerPx)
          ? nearest(
              playerPx,
              base.pedestals.filter((p) => snapshot.occupiedPedestals?.includes(p.index)),
              (p) => p.px,
            )
          : null;
        const { x1, x2, y1, y2 } = base.door.line;
        return [loot?.px ?? { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }];
      });
      const point = nearest(playerPx, candidates, (candidate) => candidate);
      return point ? { kind: "rival-base", label: "Open base", x: point.x, y: point.y } : null;
    }
  }
}

/** Space the pointer needs around its position: a label above a 24px arrow. */
const POINTER_HALF_WIDTH = 50;
const POINTER_HALF_HEIGHT = 26;
const EDGE_STEP_PX = 6;

function pointerBox(centerX: number, centerY: number): LayoutRect {
  return {
    x: centerX - POINTER_HALF_WIDTH,
    y: centerY - POINTER_HALF_HEIGHT,
    w: POINTER_HALF_WIDTH * 2,
    h: POINTER_HALF_HEIGHT * 2,
  };
}

/**
 * Puts the marker on the target when it is in clear view. Otherwise draws an arrow where
 * the line from the screen centre to the target leaves the clear area, so it never sits
 * on the HUD, the touch buttons or the tutorial card.
 */
export function placeTargetPointer(
  projected: ProjectedPoint | null,
  viewportWidth: number,
  viewportHeight: number,
  obstacles: readonly LayoutRect[],
): TargetPlacement | null {
  if (!projected || !Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null;

  const isClear = (box: LayoutRect) =>
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.w <= viewportWidth &&
    box.y + box.h <= viewportHeight &&
    !obstacles.some((obstacle) => rectsOverlap(box, obstacle));

  // A marker hangs above the target with its tip on it.
  if (
    projected.onScreen !== false &&
    isClear(pointerBox(projected.x, projected.y - POINTER_HALF_HEIGHT))
  ) {
    return { mode: "marker", x: projected.x, y: projected.y, angleRad: Math.PI / 2 };
  }

  const centerX = viewportWidth / 2;
  const centerY = viewportHeight / 2;
  const dx = projected.x - centerX;
  const dy = projected.y - centerY;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return null;

  const directionX = dx / distance;
  const directionY = dy / distance;
  // An off-screen target can project close to the centre, so always search the full radius.
  const reach =
    projected.onScreen === false ? Math.hypot(viewportWidth, viewportHeight) / 2 : distance;

  let clear: { x: number; y: number } | null = null;
  for (let travelled = 0; travelled <= reach; travelled += EDGE_STEP_PX) {
    const x = centerX + directionX * travelled;
    const y = centerY + directionY * travelled;
    if (isClear(pointerBox(x, y))) {
      clear = { x, y };
    } else if (clear) {
      break;
    }
  }

  return clear && { mode: "edge", ...clear, angleRad: Math.atan2(directionY, directionX) };
}
