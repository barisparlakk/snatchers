import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "./png-codec.mjs";
import { TARGET_SIZE } from "./normalize.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../..");
const CONFIG_PATH = path.join(REPO_ROOT, "packages/shared/game-config.json");
const NORMALIZED_DIR = path.join(REPO_ROOT, "assets/creatures/normalized");
const CREATURES_DIR = path.join(REPO_ROOT, "assets/creatures");
const PUBLIC_CREATURES_DIR = path.join(REPO_ROOT, "apps/web/public/creatures");

const SHEET_COLS = 4;
const SHEET_ROWS = 3;

function blitRgba(dst, dstW, dstH, src, srcW, srcH, dx, dy) {
  for (let y = 0; y < srcH; y += 1) {
    const ty = dy + y;
    if (ty < 0 || ty >= dstH) continue;
    for (let x = 0; x < srcW; x += 1) {
      const tx = dx + x;
      if (tx < 0 || tx >= dstW) continue;
      const sIdx = (y * srcW + x) * 4;
      const sa = src[sIdx + 3] / 255;
      if (sa === 0) continue;
      const dIdx = (ty * dstW + tx) * 4;
      const da = dst[dIdx + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      dst[dIdx] = Math.round((src[sIdx] * sa + dst[dIdx] * da * (1 - sa)) / outA);
      dst[dIdx + 1] = Math.round((src[sIdx + 1] * sa + dst[dIdx + 1] * da * (1 - sa)) / outA);
      dst[dIdx + 2] = Math.round((src[sIdx + 2] * sa + dst[dIdx + 2] * da * (1 - sa)) / outA);
      dst[dIdx + 3] = Math.round(outA * 255);
    }
  }
}

function fillRect(buf, width, height, rx, ry, rw, rh, r, g, b, a = 255) {
  const x0 = Math.max(0, rx);
  const y0 = Math.max(0, ry);
  const x1 = Math.min(width, rx + rw);
  const y1 = Math.min(height, ry + rh);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
}

function strokeRect(buf, width, height, rx, ry, rw, rh, thickness, r, g, b) {
  fillRect(buf, width, height, rx, ry, rw, thickness, r, g, b);
  fillRect(buf, width, height, rx, ry + rh - thickness, rw, thickness, r, g, b);
  fillRect(buf, width, height, rx, ry, thickness, rh, r, g, b);
  fillRect(buf, width, height, rx + rw - thickness, ry, thickness, rh, r, g, b);
}

function generateReferenceSheet(sprites) {
  const refW = 864;
  const refH = 664;
  const canvas = new Uint8Array(refW * refH * 4);

  // Dark workbench background (#141926)
  fillRect(canvas, refW, refH, 0, 0, refW, refH, 20, 25, 38, 255);

  // Top palette bar showing shared creature style tokens
  const swatches = [
    [28, 21, 36], // #1C1524 ink outline
    [255, 248, 231], // #FFF8E7 warm highlight
    [135, 146, 168], // pebble slate
    [231, 158, 98], // toaster copper
    [59, 164, 223], // bucket sky
    [247, 127, 110], // snorklet coral
    [47, 181, 104], // cactus emerald
    [141, 230, 58], // wobblin lime
    [250, 212, 59], // bananaut gold
    [255, 120, 190], // sprinkle pink
    [37, 99, 235], // quackazoid cobalt
    [245, 158, 11], // quackazoid marigold
  ];

  const swatchW = 54;
  const swatchH = 26;
  const swatchGap = 12;
  const startSwatchX = Math.floor((refW - (swatches.length * swatchW + (swatches.length - 1) * swatchGap)) / 2);
  for (let i = 0; i < swatches.length; i += 1) {
    const [r, g, b] = swatches[i];
    const sx = startSwatchX + i * (swatchW + swatchGap);
    fillRect(canvas, refW, refH, sx, 24, swatchW, swatchH, r, g, b, 255);
    strokeRect(canvas, refW, refH, sx, 24, swatchW, swatchH, 2, 48, 60, 89);
  }

  // 4x3 specimen grid of all 12 normalized creatures
  const tileSize = 184;
  const gap = 20;
  const gridW = SHEET_COLS * tileSize + (SHEET_COLS - 1) * gap;
  const startX = Math.floor((refW - gridW) / 2);
  const startY = 76;

  for (let i = 0; i < sprites.length; i += 1) {
    const col = i % SHEET_COLS;
    const row = Math.floor(i / SHEET_COLS);
    const tx = startX + col * (tileSize + gap);
    const ty = startY + row * (tileSize + gap);

    // Recessed specimen card (#1D2538 with #303C59 border)
    fillRect(canvas, refW, refH, tx, ty, tileSize, tileSize, 29, 37, 56, 255);
    strokeRect(canvas, refW, refH, tx, ty, tileSize, tileSize, 2, 48, 60, 89);

    // Subtle ground pedestal ellipse bar
    fillRect(canvas, refW, refH, tx + 34, ty + 146, tileSize - 68, 10, 18, 24, 38, 255);

    const sprite = sprites[i];
    const spriteOffset = Math.floor((tileSize - TARGET_SIZE) / 2);
    blitRgba(
      canvas,
      refW,
      refH,
      sprite.data,
      sprite.width,
      sprite.height,
      tx + spriteOffset,
      ty + spriteOffset - 2,
    );
  }

  return encodePng(refW, refH, canvas);
}

export function packCreatureAtlas() {
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  const speciesList = [...config.species].sort((a, b) => a.id - b.id);

  if (speciesList.length !== SHEET_COLS * SHEET_ROWS) {
    throw new Error(`Expected ${SHEET_COLS * SHEET_ROWS} species, found ${speciesList.length}`);
  }

  const sheetW = SHEET_COLS * TARGET_SIZE; // 512
  const sheetH = SHEET_ROWS * TARGET_SIZE; // 384
  const sheetData = new Uint8Array(sheetW * sheetH * 4);

  /** @type {Record<string, unknown>} */
  const frames = {};
  /** @type {Record<string, { id: number, key: string, name: string, frame: string }>} */
  const speciesById = {};
  const decodedSprites = [];

  for (let index = 0; index < speciesList.length; index += 1) {
    const species = speciesList[index];
    const spritePath = path.join(NORMALIZED_DIR, `${species.key}.png`);
    if (!existsSync(spritePath)) {
      throw new Error(`Missing normalized sprite for "${species.key}": ${spritePath}`);
    }

    const decoded = decodePng(readFileSync(spritePath));
    if (decoded.width !== TARGET_SIZE || decoded.height !== TARGET_SIZE) {
      throw new Error(
        `Sprite "${species.key}" must be ${TARGET_SIZE}x${TARGET_SIZE}, got ${decoded.width}x${decoded.height}`,
      );
    }

    const col = index % SHEET_COLS;
    const row = Math.floor(index / SHEET_COLS);
    const fx = col * TARGET_SIZE;
    const fy = row * TARGET_SIZE;

    blitRgba(sheetData, sheetW, sheetH, decoded.data, TARGET_SIZE, TARGET_SIZE, fx, fy);
    decodedSprites.push(decoded);

    frames[species.key] = {
      frame: { x: fx, y: fy, w: TARGET_SIZE, h: TARGET_SIZE },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: TARGET_SIZE, h: TARGET_SIZE },
      sourceSize: { w: TARGET_SIZE, h: TARGET_SIZE },
      pivot: { x: 0.5, y: 0.5 },
    };

    speciesById[String(species.id)] = {
      id: species.id,
      key: species.key,
      name: species.name,
      frame: species.key,
    };
  }

  const atlas = {
    frames,
    meta: {
      app: "snatchers-creature-pipeline",
      version: "1.0",
      image: "creatures.png",
      format: "RGBA8888",
      size: { w: sheetW, h: sheetH },
      scale: "1",
      cellSize: TARGET_SIZE,
      grid: { cols: SHEET_COLS, rows: SHEET_ROWS },
      speciesById,
    },
  };

  mkdirSync(CREATURES_DIR, { recursive: true });
  mkdirSync(PUBLIC_CREATURES_DIR, { recursive: true });

  const sheetPath = path.join(CREATURES_DIR, "creatures.png");
  const atlasPath = path.join(CREATURES_DIR, "creatures.json");
  const refSheetPath = path.join(CREATURES_DIR, "reference-sheet.png");

  writeFileSync(sheetPath, encodePng(sheetW, sheetH, sheetData));
  writeFileSync(atlasPath, `${JSON.stringify(atlas, null, 2)}\n`, "utf8");
  writeFileSync(refSheetPath, generateReferenceSheet(decodedSprites));

  // Mirror built atlas to Next.js static public directory for Phaser runtime loading
  copyFileSync(sheetPath, path.join(PUBLIC_CREATURES_DIR, "creatures.png"));
  copyFileSync(atlasPath, path.join(PUBLIC_CREATURES_DIR, "creatures.json"));

  return {
    sheetPath,
    atlasPath,
    refSheetPath,
    width: sheetW,
    height: sheetH,
    frameCount: Object.keys(frames).length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = packCreatureAtlas();
  console.log(
    `Packed ${result.frameCount} species into ${path.relative(REPO_ROOT, result.sheetPath)} (${result.width}x${result.height}) + ${path.relative(REPO_ROOT, result.atlasPath)} + reference sheet`,
  );
}
