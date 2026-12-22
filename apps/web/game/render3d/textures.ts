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
 * with fine asphalt grain, faint painted yard lines, parking-bay markings, and belt lanes.
 */
export function createYardFloorTexture(
  arena: ArenaContract,
  anisotropy = 4,
): THREE.CanvasTexture {
  const pxPerTile = 24;
  const w = arena.widthTiles * pxPerTile;
  const h = arena.heightTiles * pxPerTile;
  const [canvas, ctx] = makeCanvas(w, h);

  // Base dark grey-violet asphalt calibrated for ACES filmic + night-shift lighting
  // so unlit yard floor pixels render right around DEPOT_COLORS.asphalt (#26253F).
  ctx.fillStyle = "#444459";
  ctx.fillRect(0, 0, w, h);

  // Subtle deterministic concrete/asphalt slab variation (very gentle so asphalt stays matte)
  for (let ty = 0; ty < arena.heightTiles; ty += 2) {
    for (let tx = 0; tx < arena.widthTiles; tx += 2) {
      const hash = ((tx * 73856093) ^ (ty * 19349663)) >>> 0;
      const shade = (hash % 5) - 2; // -2..+2
      if (shade !== 0) {
        ctx.fillStyle =
          shade > 0 ? "rgba(220, 218, 238, 0.015)" : "rgba(12, 11, 24, 0.028)";
        ctx.fillRect(tx * pxPerTile, ty * pxPerTile, pxPerTile * 2, pxPerTile * 2);
      }
    }
  }

  // Fine deterministic asphalt aggregate speckle
  let seed = 0x51a7c3d1;
  for (let i = 0; i < 4200; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const rx = seed % w;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const ry = seed % h;
    ctx.fillStyle = (seed & 1) === 0 ? "rgba(236, 232, 247, 0.025)" : "rgba(10, 9, 22, 0.04)";
    ctx.fillRect(rx, ry, 2, 2);
  }

  // Faint concrete expansion seams every 4 tiles (subtle, never grid-like)
  ctx.strokeStyle = "rgba(20, 19, 38, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let tx = 4; tx < arena.widthTiles; tx += 4) {
    const x = tx * pxPerTile + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let ty = 4; ty < arena.heightTiles; ty += 4) {
    const y = ty * pxPerTile + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();

  // Faint painted yard line style (dusty chalk-slate on asphalt)
  const paintStroke = "rgba(176, 173, 206, 0.25)";
  const paintSoft = "rgba(176, 173, 206, 0.16)";

  // Painted plaza apron perimeter line
  const plaza = arena.plaza.tileRect;
  ctx.strokeStyle = paintSoft;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(
    plaza.x * pxPerTile + 4,
    plaza.y * pxPerTile + 4,
    plaza.w * pxPerTile - 8,
    plaza.h * pxPerTile - 8,
  );

  // Parking-bay stall lines along north & south plaza shoulders (between & below bases)
  ctx.strokeStyle = paintStroke;
  ctx.lineWidth = 3;
  ctx.beginPath();
  // South yard parking stalls (y = 24..28)
  const southStallTop = 24.5 * pxPerTile;
  const southStallBot = 28.4 * pxPerTile;
  for (let tx = 8; tx <= 52; tx += 4) {
    const x = tx * pxPerTile;
    ctx.moveTo(x, southStallTop);
    ctx.lineTo(x + 12, southStallBot);
  }
  // North yard parking stalls, three of them centred in the gap between two top bases
  const northStallTop = 9.5 * pxPerTile;
  const northStallBot = 13.0 * pxPerTile;
  const topBases = arena.bases.filter((base) => base.side === "top").map((base) => base.tileRect);
  for (const [i, left] of topBases.slice(0, -1).entries()) {
    const gapCenter = (left.x + left.w + topBases[i + 1].x) / 2;
    for (const offset of [-4, 0, 4]) {
      const x = (gapCenter + offset) * pxPerTile;
      ctx.moveTo(x, northStallTop);
      ctx.lineTo(x + 10, northStallBot);
    }
  }
  ctx.stroke();

  // Subtle dashed traffic lane lines flanking the conveyor belt
  const belt = arena.belt.tileRect;
  ctx.save();
  ctx.strokeStyle = paintStroke;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([16, 12]);

  const laneNorthY = (belt.y - 2.4) * pxPerTile;
  const laneSouthY = (belt.y + belt.h + 2.4) * pxPerTile;
  const laneStartX = (belt.x - 1.5) * pxPerTile;
  const laneEndX = (belt.x + belt.w + 1.5) * pxPerTile;

  ctx.beginPath();
  ctx.moveTo(laneStartX, laneNorthY);
  ctx.lineTo(laneEndX, laneNorthY);
  ctx.moveTo(laneStartX, laneSouthY);
  ctx.lineTo(laneEndX, laneSouthY);
  ctx.stroke();
  ctx.restore();

  // Loading bay guidelines outside each base doorway
  ctx.strokeStyle = paintSoft;
  ctx.lineWidth = 2;
  for (const base of arena.bases) {
    const door = base.door.tileRect;
    const cx = (door.x + door.w / 2) * pxPerTile;
    const outDir = base.door.inwardNormal.y < 0 ? 1 : -1;
    const bayY = (door.y + (outDir > 0 ? door.h + 0.45 : -0.45)) * pxPerTile;
    const bayW = (door.w + 1.8) * pxPerTile;
    const bayH = 1.8 * pxPerTile;
    const topY = outDir > 0 ? bayY : bayY - bayH;
    ctx.strokeRect(cx - bayW / 2, topY, bayW, bayH);
  }

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates a subtle matte-satin roughness variation map for the asphalt floor
 * so warm sodium lamp pools pick up gentle surface variation without looking wet or glossy.
 */
export function createAsphaltRoughnessTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);

  // Base matte roughness (~0.88 -> byte 224)
  ctx.fillStyle = "rgb(228, 228, 228)";
  ctx.fillRect(0, 0, size, size);

  // Subtle worn-asphalt patches (still matte, ~0.72..0.94)
  let seed = 0x2c4f9b11;
  for (let i = 0; i < 42; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const x = seed % size;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const y = seed % size;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const r = 14 + (seed % 34);
    const val = (seed & 1) === 0 ? 194 : 244;

    const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, `rgba(${val}, ${val}, ${val}, 0.45)`);
    grad.addColorStop(1, `rgba(${val}, ${val}, ${val}, 0.0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = finalizeTexture(canvas, { repeat: true, srgb: false, anisotropy });
  tex.repeat.set(6, 4);
  return tex;
}

/**
 * Generates a subtle matte masonry/panel texture for instanced arena walls.
 */
export function createWallBlockTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);

  // Subtle architectural mortar courses & recessed panel border
  ctx.strokeStyle = "rgba(23, 22, 43, 0.24)";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, size - 4, size - 4);

  ctx.strokeStyle = "rgba(23, 22, 43, 0.16)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.36);
  ctx.lineTo(size, size * 0.36);
  ctx.moveTo(0, size * 0.7);
  ctx.lineTo(size, size * 0.7);
  ctx.moveTo(size * 0.5, 0);
  ctx.lineTo(size * 0.5, size * 0.36);
  ctx.moveTo(size * 0.25, size * 0.36);
  ctx.lineTo(size * 0.25, size * 0.7);
  ctx.moveTo(size * 0.75, size * 0.36);
  ctx.lineTo(size * 0.75, size * 0.7);
  ctx.stroke();

  ctx.strokeStyle = "rgba(236, 232, 247, 0.07)";
  ctx.lineWidth = 2;
  ctx.strokeRect(8, 8, size - 16, size - 16);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates repeating diagonal orange/ink hazard stripes for base doorways.
 */
export function createHazardStripeTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.fillStyle = DEPOT_COLORS.inkHex;
  ctx.fillRect(0, 0, size, size);

  // Matte weathered depot hazard amber-orange
  ctx.fillStyle = "#D48832";
  const stripeW = 22;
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
 * Generates the dark ribbed conveyor belt surface with subtle stenciled chevrons
 * pointing along `+U`. On the centre-out belt, each half orients `+U` outward
 * from the spawn hatch and decrements `offset.x` to scroll away from the centre.
 */
export function createBeltSurfaceTexture(
  anisotropy = 4,
  repeatX = 18,
): THREE.CanvasTexture {
  const w = 128;
  const h = 128;
  const [canvas, ctx] = makeCanvas(w, h);

  // Dark matte vulcanized rubber belt track
  ctx.fillStyle = "#1E1D31";
  ctx.fillRect(0, 0, w, h);

  // Edge wear runners (symmetric top and bottom so rotated halves mirror seamlessly)
  ctx.fillStyle = "#26253D";
  ctx.fillRect(0, 0, w, 10);
  ctx.fillRect(0, h - 10, w, 10);

  // Cross-belt rubber ribs/slats (4 per tile repeat, inset from x=0/w to avoid wrap seams)
  for (let x = 14; x < w; x += 32) {
    ctx.fillStyle = "rgba(12, 11, 24, 0.55)";
    ctx.fillRect(x, 10, 4, h - 20);
    ctx.fillStyle = "rgba(120, 116, 158, 0.12)";
    ctx.fillRect(x + 4, 10, 2, h - 20);
  }

  // Subtle stenciled chevron centered cleanly between slats (matte paint, not a glowing arrow)
  ctx.strokeStyle = "rgba(218, 168, 92, 0.44)";
  ctx.lineWidth = 5;
  ctx.lineCap = "butt";
  ctx.lineJoin = "miter";
  ctx.beginPath();
  ctx.moveTo(56, 44);
  ctx.lineTo(74, h / 2);
  ctx.lineTo(56, h - 44);
  ctx.stroke();

  const tex = finalizeTexture(canvas, { repeat: true, srgb: true, anisotropy });
  tex.repeat.set(repeatX, 1);
  return tex;
}

/**
 * Generates a crew-coloured interior base floor with subtle concrete joints and rim border.
 */
export function createBaseFloorTexture(
  theme: BaseColorTheme,
  anisotropy = 4,
): THREE.CanvasTexture {
  const w = 256;
  const h = 192;
  const [canvas, ctx] = makeCanvas(w, h);

  // Base dark lockup slab tinted in crew colour (matte painted concrete)
  ctx.fillStyle = DEPOT_COLORS.panelHex;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.fillStyle = theme.fillHex;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  // Subtle interior slab grid
  ctx.strokeStyle = "rgba(23, 22, 43, 0.3)";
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

  // Muted crew rim perimeter border
  ctx.save();
  ctx.globalAlpha = 0.65;
  ctx.strokeStyle = theme.rimHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, w - 16, h - 16);
  ctx.restore();

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates the BANK kiosk front terminal faceplate texture.
 */
export function createBankKioskTexture(anisotropy = 4): THREE.CanvasTexture {
  const w = 128;
  const h = 104;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.fillStyle = "#26253E";
  ctx.fillRect(0, 0, w, h);

  // Header sign plate
  ctx.fillStyle = "#1A192E";
  ctx.fillRect(8, 8, w - 16, 24);
  ctx.fillStyle = DEPOT_COLORS.chalkHex;
  ctx.font = "800 18px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("BANK", w / 2, 21);

  // Terminal screen recess
  ctx.fillStyle = "#3E4266";
  ctx.fillRect(16, 40, w - 32, 30);
  ctx.fillStyle = "#7D88B8";
  ctx.fillRect(20, 44, w - 40, 22);

  // Card / cash slot
  ctx.fillStyle = "#121122";
  ctx.fillRect(24, 80, w - 48, 10);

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

  ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  for (let y = 12; y < h; y += 22) {
    ctx.fillRect(0, y, w, 4);
  }

  ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
  ctx.fillRect(0, 0, w, 5);
  ctx.fillRect(0, h - 5, w, 5);
  ctx.fillRect(0, 0, 5, h);
  ctx.fillRect(w - 5, 0, 5, h);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy: 1 });
}

/**
 * Generates an alpha-tested chain-link fence diamond mesh texture.
 */
export function createChainLinkTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = "#7B7898";
  ctx.lineWidth = 3;

  const step = 16;
  ctx.beginPath();
  for (let i = -size; i < size * 2; i += step) {
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.moveTo(i + size, 0);
    ctx.lineTo(i, size);
  }
  ctx.stroke();

  const tex = finalizeTexture(canvas, { repeat: true, srgb: true, anisotropy });
  tex.repeat.set(5, 1);
  return tex;
}

/**
 * Generates a matte dark wooden shipping-crate panel texture with corner frame & cross brace.
 */
export function createCrateTexture(anisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);

  // Muted dark night-shifted crate timber (warm-neutral brown toned down for night)
  ctx.fillStyle = "#5B4638";
  ctx.fillRect(0, 0, size, size);

  // Horizontal plank seams
  ctx.strokeStyle = "rgba(22, 16, 16, 0.42)";
  ctx.lineWidth = 3;
  for (let y = 26; y < size; y += 26) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Diagonal shipping crate brace
  ctx.strokeStyle = "#6E5645";
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo(14, size - 14);
  ctx.lineTo(size - 14, 14);
  ctx.stroke();

  // Outer frame battens
  ctx.strokeStyle = "#765D4B";
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, size - 14, size - 14);

  // Crisp dark inset shadow line
  ctx.strokeStyle = "rgba(18, 15, 24, 0.55)";
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, size - 28, size - 28);

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
}

/**
 * Generates a flush metallic yard drain grate texture.
 */
export function createDrainGrateTexture(anisotropy = 4): THREE.CanvasTexture {
  const w = 96;
  const h = 64;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.fillStyle = "#2E2D44";
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "#4A4866";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);

  ctx.fillStyle = "#11101F";
  for (let x = 10; x < w - 10; x += 12) {
    ctx.fillRect(x, 10, 6, h - 20);
  }

  return finalizeTexture(canvas, { repeat: false, srgb: true, anisotropy });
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
 * Generates a soft warm radial glow disc for sodium street-lamp diffusers.
 */
export function createLampGlowTexture(): THREE.CanvasTexture {
  const size = 64;
  const [canvas, ctx] = makeCanvas(size, size);

  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.04,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0.0, "rgba(255, 232, 175, 0.85)");
  grad.addColorStop(0.35, "rgba(255, 178, 63, 0.42)");
  grad.addColorStop(0.75, "rgba(255, 178, 63, 0.1)");
  grad.addColorStop(1.0, "rgba(255, 178, 63, 0.0)");

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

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
