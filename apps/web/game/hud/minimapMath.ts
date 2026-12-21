import type { ArenaContract, ArenaPx, ArenaRect } from "../render/types";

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
