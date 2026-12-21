import type { ArenaBelt, ArenaContract, ArenaPx, ArenaRect } from "../render/types";

export interface MinimapLayout {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly padding: number;
}

/**
 * Computes responsive top-right minimap placement while preserving the arena's
 * exact aspect ratio and staying comfortably inside narrow 375px screens.
 */
export function computeMinimapLayout(
  viewportWidth: number,
  viewportHeight: number,
  worldWidthPx: number,
  worldHeightPx: number,
): MinimapLayout {
  const aspect = worldWidthPx / Math.max(1, worldHeightPx);

  let width: number;
  let margin: number;
  if (viewportWidth >= 900) {
    width = 192;
    margin = 16;
  } else if (viewportWidth >= 560) {
    width = 156;
    margin = 12;
  } else {
    width = Math.min(126, Math.max(96, Math.floor(viewportWidth * 0.32)));
    margin = 10;
  }

  let height = Math.round(width / aspect);
  const maxHeight = Math.max(60, Math.floor(viewportHeight * 0.28));
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height * aspect);
  }

  const padding = 4;
  const innerW = Math.max(1, width - padding * 2);
  const innerH = Math.max(1, height - padding * 2);

  return {
    x: Math.max(margin, Math.floor(viewportWidth - width - margin)),
    y: margin,
    width,
    height,
    scaleX: innerW / Math.max(1, worldWidthPx),
    scaleY: innerH / Math.max(1, worldHeightPx),
    padding,
  };
}

/**
 * Projects a world-space point (px) into viewport-space minimap coordinates
 * (used by the Phaser HUD-camera minimap).
 */
export function worldToMinimapPoint(
  layout: MinimapLayout,
  worldX: number,
  worldY: number,
): ArenaPx {
  return {
    x: layout.x + layout.padding + worldX * layout.scaleX,
    y: layout.y + layout.padding + worldY * layout.scaleY,
  };
}

/**
 * Projects a world-space rectangle (px) into viewport-space minimap coordinates.
 */
export function worldRectToMinimapRect(layout: MinimapLayout, rect: ArenaRect): ArenaRect {
  return {
    x: layout.x + layout.padding + rect.x * layout.scaleX,
    y: layout.y + layout.padding + rect.y * layout.scaleY,
    w: rect.w * layout.scaleX,
    h: rect.h * layout.scaleY,
  };
}

/**
 * Projects a world-space point (px) into local SVG coordinates inside a
 * `0 0 layout.width layout.height` viewBox.
 */
export function projectToMinimap(px: ArenaPx, layout: MinimapLayout): ArenaPx {
  return {
    x: layout.padding + px.x * layout.scaleX,
    y: layout.padding + px.y * layout.scaleY,
  };
}

/**
 * Projects a world-space rectangle (px) into local SVG coordinates inside a
 * `0 0 layout.width layout.height` viewBox.
 */
export function projectRectToMinimap(rect: ArenaRect, layout: MinimapLayout): ArenaRect {
  return {
    x: layout.padding + rect.x * layout.scaleX,
    y: layout.padding + rect.y * layout.scaleY,
    w: rect.w * layout.scaleX,
    h: rect.h * layout.scaleY,
  };
}

interface TileRun {
  readonly tx: number;
  readonly ty: number;
  readonly tw: number;
  th: number;
}

/**
 * Converts the arena's packed LSB-first row-major wallBitmap into a compact list
 * of non-overlapping world-pixel rectangles by merging horizontal runs and
 * coalescing matching consecutive vertical spans.
 */
export function extractWallRects(arena: ArenaContract): ArenaRect[] {
  const { widthTiles, heightTiles, tileSize, wallBitmap } = arena;
  const bytes = wallBitmap.bytes;

  const isWall = (tx: number, ty: number): boolean => {
    const idx = ty * widthTiles + tx;
    const byte = bytes[idx >> 3];
    if (byte === undefined) return false;
    return ((byte >> (idx & 7)) & 1) === 1;
  };

  const completed: TileRun[] = [];
  let active = new Map<string, TileRun>();

  for (let ty = 0; ty < heightTiles; ty += 1) {
    const nextActive = new Map<string, TileRun>();
    let tx = 0;

    while (tx < widthTiles) {
      if (!isWall(tx, ty)) {
        tx += 1;
        continue;
      }

      const start = tx;
      while (tx < widthTiles && isWall(tx, ty)) {
        tx += 1;
      }
      const tw = tx - start;
      const key = `${start}:${tw}`;
      const existing = active.get(key);

      if (existing) {
        existing.th += 1;
        nextActive.set(key, existing);
        active.delete(key);
      } else {
        nextActive.set(key, { tx: start, ty, tw, th: 1 });
      }
    }

    for (const run of active.values()) {
      completed.push(run);
    }
    active = nextActive;
  }

  for (const run of active.values()) {
    completed.push(run);
  }

  completed.sort((a, b) => (a.ty !== b.ty ? a.ty - b.ty : a.tx - b.tx));

  return completed.map((run) => ({
    x: run.tx * tileSize,
    y: run.ty * tileSize,
    w: run.tw * tileSize,
    h: run.th * tileSize,
  }));
}

function roundCoord(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/**
 * Serializes world-space wall rectangles into a single compact SVG `<path d>`
 * string in local SVG coordinates.
 */
export function wallRectsToSvgPath(
  wallRects: readonly ArenaRect[],
  layout: MinimapLayout,
): string {
  const parts: string[] = [];
  for (const rect of wallRects) {
    const mapped = projectRectToMinimap(rect, layout);
    const x = roundCoord(mapped.x);
    const y = roundCoord(mapped.y);
    const w = roundCoord(mapped.w);
    const h = roundCoord(mapped.h);
    parts.push(`M${x} ${y}h${w}v${h}h-${w}Z`);
  }
  return parts.join("");
}

export interface MinimapBeltChevron {
  readonly direction: "left" | "right";
  readonly cx: number;
  readonly tipX: number;
  readonly tailX: number;
  readonly path: string;
}

export interface MinimapBeltMarks {
  readonly beltRect: ArenaRect;
  readonly displayY: number;
  readonly displayH: number;
  readonly spawnPoint: ArenaPx;
  readonly spawnBox: ArenaRect;
  readonly spawnCore: ArenaRect;
  readonly chevrons: readonly MinimapBeltChevron[];
}

/**
 * Computes centre-out belt chevrons (left half pointing left, right half pointing right)
 * and a compact centre spawn hatch marker strictly from `belt.pxRect` and `belt.spawnPx`.
 */
export function computeMinimapBeltMarks(
  belt: ArenaBelt,
  layout: MinimapLayout,
): MinimapBeltMarks {
  const beltRect = projectRectToMinimap(belt.pxRect, layout);
  const spawnPoint = projectToMinimap(belt.spawnPx, layout);
  const beltMidY = beltRect.y + beltRect.h / 2;
  const displayH = Math.max(4, beltRect.h);
  const displayY = beltMidY - displayH / 2;

  const chevronHalfH = Math.max(1.7, Math.min(3.0, displayH * 0.38));
  const chevronW = chevronHalfH * 1.05;

  const leftSpan = Math.max(0, spawnPoint.x - beltRect.x);
  const rightSpan = Math.max(0, beltRect.x + beltRect.w - spawnPoint.x);
  const outwardFractions = [0.34, 0.7] as const;

  const chevrons: MinimapBeltChevron[] = [];

  for (const fraction of outwardFractions) {
    const cx = spawnPoint.x - leftSpan * fraction;
    const tipX = cx - chevronW / 2;
    const tailX = cx + chevronW / 2;
    chevrons.push({
      direction: "left",
      cx,
      tipX,
      tailX,
      path: `M${tailX.toFixed(2)} ${(beltMidY - chevronHalfH).toFixed(2)}L${tipX.toFixed(2)} ${beltMidY.toFixed(2)}L${tailX.toFixed(2)} ${(beltMidY + chevronHalfH).toFixed(2)}`,
    });
  }

  for (const fraction of outwardFractions) {
    const cx = spawnPoint.x + rightSpan * fraction;
    const tipX = cx + chevronW / 2;
    const tailX = cx - chevronW / 2;
    chevrons.push({
      direction: "right",
      cx,
      tipX,
      tailX,
      path: `M${tailX.toFixed(2)} ${(beltMidY - chevronHalfH).toFixed(2)}L${tipX.toFixed(2)} ${beltMidY.toFixed(2)}L${tailX.toFixed(2)} ${(beltMidY + chevronHalfH).toFixed(2)}`,
    });
  }

  const spawnBoxW = Math.max(4.6, Math.min(6.4, displayH * 1.05));
  const spawnBoxH = displayH + 2;
  const spawnCoreSize = Math.max(2, Math.min(2.8, spawnBoxW * 0.42));

  return {
    beltRect,
    displayY,
    displayH,
    spawnPoint,
    spawnBox: {
      x: spawnPoint.x - spawnBoxW / 2,
      y: beltMidY - spawnBoxH / 2,
      w: spawnBoxW,
      h: spawnBoxH,
    },
    spawnCore: {
      x: spawnPoint.x - spawnCoreSize / 2,
      y: beltMidY - spawnCoreSize / 2,
      w: spawnCoreSize,
      h: spawnCoreSize,
    },
    chevrons,
  };
}

/**
 * Builds a concise screen-reader label for the minimap SVG.
 */
export function buildMinimapAriaLabel(
  playerCount: number,
  localBaseIndex: number | null,
): string {
  const count = Math.max(0, Math.trunc(playerCount));
  const playersPhrase = count === 1 ? "1 player" : `${count} players`;
  if (localBaseIndex === null || !Number.isFinite(localBaseIndex)) {
    return `Arena map, ${playersPhrase}`;
  }
  return `Arena map, ${playersPhrase}, your base ${Math.trunc(localBaseIndex) + 1}`;
}
