import * as THREE from "three";
import { DEPOT_COLORS, type BaseColorTheme } from "../render/palette";
import type { ArenaContract } from "../render/types";

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context for procedural texture");
  }
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  opts: {
    repeat?: boolean;
    srgb?: boolean;
    anisotropy?: number;
  } = {},
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.repeat) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
  } else {
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
  }
  texture.anisotropy = opts.anisotropy ?? 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates the matte asphalt depot floor texture aligned 1:1 with `arena` (60x40 tiles),
 * including subtle tile joints, painted yard lines around the plaza, and belt loading bay marks.
 */
export function createYardFloorTexture(
  arena: ArenaContract,
  anisotropy = 4,
): THREE.CanvasTexture {
  const pxPerTile = 24;
  const w = arena.widthTiles * pxPerTile;
  const h = arena.heightTiles * pxPerTile;
  const [canvas, ctx] = makeCanvas(w, h);

  // Base matte asphalt fill
  ctx.fillStyle = DEPOT_COLORS.asphaltHex;
  ctx.fillRect(0, 0, w, h);

  // Subtle deterministic asphalt slab variation (matte freight yard concrete panels)
  for (let ty = 0; ty < arena.heightTiles; ty += 2) {
    for (let tx = 0; tx < arena.widthTiles; tx += 2) {
      const hash = ((tx * 73856093) ^ (ty * 19349663)) >>> 0;
      const shade = (hash % 3) - 1; // -1, 0, +1
      if (shade !== 0) {
        ctx.fillStyle = shade > 0 ? "rgba(236, 232, 247, 0.018)" : "rgba(10, 9, 24, 0.045)";
        ctx.fillRect(tx * pxPerTile, ty * pxPerTile, pxPerTile * 2, pxPerTile * 2);
      }
    }
  }

  // Faint concrete expansion grid lines every 2 tiles
  ctx.strokeStyle = "rgba(58, 56, 88, 0.38)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let tx = 0; tx <= arena.widthTiles; tx += 2) {
    const x = tx * pxPerTile + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let ty = 0; ty <= arena.heightTiles; ty += 2) {
    const y = ty * pxPerTile + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();

  // Painted plaza boundary rectangle from contract
  const plaza = arena.plaza.tileRect;
  ctx.strokeStyle = DEPOT_COLORS.yardLineHex;
  ctx.lineWidth = 3;
  ctx.strokeRect(
    plaza.x * pxPerTile + 4,
    plaza.y * pxPerTile + 4,
    plaza.w * pxPerTile - 8,
    plaza.h * pxPerTile - 8,
  );

  // Dashed traffic lane markings parallel to the conveyor belt
  const belt = arena.belt.tileRect;
  ctx.save();
  ctx.strokeStyle = DEPOT_COLORS.yardLineHex;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([14, 10]);

  const laneNorthY = (belt.y - 2.2) * pxPerTile;
  const laneSouthY = (belt.y + belt.h + 2.2) * pxPerTile;
  const laneStartX = (belt.x - 1) * pxPerTile;
  const laneEndX = (belt.x + belt.w + 1) * pxPerTile;

  ctx.beginPath();
  ctx.moveTo(laneStartX, laneNorthY);
  ctx.lineTo(laneEndX, laneNorthY);
  ctx.moveTo(laneStartX, laneSouthY);
  ctx.lineTo(laneEndX, laneSouthY);
  ctx.stroke();
  ctx.restore();

  // Loading bay cross-ticks outside each base doorway
  ctx.strokeStyle = DEPOT_COLORS.yardLineHex;
  ctx.lineWidth = 2;
  for (const base of arena.bases) {
    const door = base.door.tileRect;
    const cx = (door.x + door.w / 2) * pxPerTile;
    const outDir = base.door.inwardNormal.y < 0 ? 1 : -1;
    const bayY = (door.y + (outDir > 0 ? door.h + 0.3 : -0.3)) * pxPerTile;
    const bayW = (door.w + 1.4) * pxPerTile;
    const bayH = 1.6 * pxPerTile;

    const topY = outDir > 0 ? bayY : bayY - bayH;
    ctx.strokeRect(cx - bayW / 2, topY, bayW, bayH);
  }

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates a subtle matte panel-block texture for instanced arena walls.
 * Combined with per-face vertex colors (lighter cap on top face, panel/ink sides).
 */
export function createWallBlockTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);

  // Subtle recessed panel inset for crisp low-poly architectural edges
  ctx.strokeStyle = "rgba(23, 22, 43, 0.28)";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, size - 6, size - 6);

  ctx.strokeStyle = "rgba(236, 232, 247, 0.08)";
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, size - 20, size - 20);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates repeating diagonal sodium/ink hazard stripes for base doorways.
 */
export function createHazardStripeTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.fillStyle = DEPOT_COLORS.inkHex;
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = DEPOT_COLORS.sodiumHex;
  const stripeW = 24;
  for (let offset = -size; offset < size * 2; offset += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(offset, size);
    ctx.lineTo(offset + stripeW, size);
    ctx.lineTo(offset + stripeW + size, 0);
    ctx.lineTo(offset + size, 0);
    ctx.closePath();
    ctx.fill();
  }

  // Crisp ink border top/bottom so the doorway threshold reads cleanly
  ctx.fillStyle = DEPOT_COLORS.inkHex;
  ctx.fillRect(0, 0, size, 8);
  ctx.fillRect(0, size - 8, size, 8);

  const tex = finalizeTexture(canvas, { repeat: true, srgb: true, anisotropy });
  tex.repeat.set(2, 1);
  return tex;
}

/**
 * Generates the dark conveyor belt surface texture with sodium directional chevrons
 * pointing left-to-right (+U). Offset U negatively each frame to scroll left->right.
 */
export function createBeltSurfaceTexture(anisotropy = 4): THREE.CanvasTexture {
  const w = 128;
  const h = 128;
  const [canvas, ctx] = makeCanvas(w, h);

  // Dark matte belt track
  ctx.fillStyle = "#19182D";
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal belt edge runners
  ctx.fillStyle = "#22203B";
  ctx.fillRect(0, 0, w, 10);
  ctx.fillRect(0, h - 10, w, 10);

  // Slat seam
  ctx.strokeStyle = "rgba(58, 56, 88, 0.55)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(4, 10);
  ctx.lineTo(4, h - 10);
  ctx.stroke();

  // Center guide line
  ctx.strokeStyle = "rgba(255, 178, 63, 0.16)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  // Bold sodium chevron pointing right (+x)
  ctx.strokeStyle = DEPOT_COLORS.sodiumHex;
  ctx.lineWidth = 8;
  ctx.lineCap = "square";
  ctx.lineJoin = "miter";
  ctx.beginPath();
  ctx.moveTo(44, 28);
  ctx.lineTo(84, h / 2);
  ctx.lineTo(44, h - 28);
  ctx.stroke();

  const tex = finalizeTexture(canvas, { repeat: true, srgb: true, anisotropy });
  // Belt is 36 units long by 2 units wide -> 18 repeating chevron tiles
  tex.repeat.set(18, 1);
  return tex;
}

/**
 * Generates a crew-coloured interior base floor with crisp rim corner brackets.
 */
export function createBaseFloorTexture(
  theme: BaseColorTheme,
  anisotropy = 4,
): THREE.CanvasTexture {
  const w = 256;
  const h = 192;
  const [canvas, ctx] = makeCanvas(w, h);

  // Deep muted base floor tinted with crew colour
  ctx.fillStyle = DEPOT_COLORS.panelHex;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.globalAlpha = 0.24;
  ctx.fillStyle = theme.fillHex;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  // Subtle interior tile grid
  ctx.strokeStyle = "rgba(23, 22, 43, 0.35)";
  ctx.lineWidth = 2;
  for (let x = 0; x <= w; x += w / 6) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += h / 4) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Crew rim perimeter frame
  ctx.strokeStyle = theme.rimHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(6, 6, w - 12, h - 12);

  // Corner lockup brackets
  const b = 22;
  ctx.strokeStyle = theme.rimHex;
  ctx.lineWidth = 6;
  ctx.beginPath();
  // TL
  ctx.moveTo(14, 14 + b);
  ctx.lineTo(14, 14);
  ctx.lineTo(14 + b, 14);
  // TR
  ctx.moveTo(w - 14 - b, 14);
  ctx.lineTo(w - 14, 14);
  ctx.lineTo(w - 14, 14 + b);
  // BL
  ctx.moveTo(14, h - 14 - b);
  ctx.lineTo(14, h - 14);
  ctx.lineTo(14 + b, h - 14);
  // BR
  ctx.moveTo(w - 14 - b, h - 14);
  ctx.lineTo(w - 14, h - 14);
  ctx.lineTo(w - 14, h - 14 - b);
  ctx.stroke();

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates a translucent horizontal security-bar texture for locked rival base doorways.
 */
export function createBarrierTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 128;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.clearRect(0, 0, w, h);

  // Subtle translucent fill
  ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
  ctx.fillRect(0, 0, w, h);

  // Horizontal security bars
  ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
  for (let y = 12; y < h; y += 22) {
    ctx.fillRect(0, y, w, 5);
  }

  // Crisp frame edges
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.fillRect(0, 0, w, 6);
  ctx.fillRect(0, h - 6, w, 6);
  ctx.fillRect(0, 0, 6, h);
  ctx.fillRect(w - 6, 0, 6, h);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy: 1 });
}

/**
 * Generates a vertical fade texture for the legendary creature's additive light beam.
 */
export function createBeamTexture(): THREE.CanvasTexture {
  const w = 32;
  const h = 128;
  const [canvas, ctx] = makeCanvas(w, h);

  const grad = ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0.0, "rgba(255, 214, 92, 0.95)");
  grad.addColorStop(0.25, "rgba(255, 196, 72, 0.52)");
  grad.addColorStop(0.7, "rgba(255, 178, 63, 0.16)");
  grad.addColorStop(1.0, "rgba(255, 178, 63, 0.0)");

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy: 1 });
}

/**
 * Generates a soft dark contact-shadow disc placed directly under players & creatures.
 */
export function createGroundShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const [canvas, ctx] = makeCanvas(size, size);

  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.1,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0, "rgba(10, 9, 22, 0.62)");
  grad.addColorStop(0.65, "rgba(10, 9, 22, 0.28)");
  grad.addColorStop(1, "rgba(10, 9, 22, 0.0)");

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy: 1 });
}
