import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "./png-codec.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../..");
const CONFIG_PATH = path.join(REPO_ROOT, "packages/shared/game-config.json");
const RAW_DIR = path.join(REPO_ROOT, "assets/creatures/raw");
const NORMALIZED_DIR = path.join(REPO_ROOT, "assets/creatures/normalized");

export const TARGET_SIZE = 128;
export const SAFE_PADDING = 8;
export const INNER_BOX = TARGET_SIZE - SAFE_PADDING * 2; // 112x112 active area

/**
 * Flood-fill background removal from image edges when source PNG has an opaque backdrop
 * (e.g. chroma green, solid white, or studio backdrop). Preserves sprites that already have
 * transparent corners.
 *
 * @param {Uint8Array} data RGBA pixel buffer (mutated in place)
 * @param {number} width
 * @param {number} height
 * @returns {boolean} true if background removal ran
 */
export function removeOpaqueBackground(data, width, height) {
  const cornerCoords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];

  // If at least 3 corners are already transparent, preserve existing alpha channel.
  let opaqueCorners = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (const [cx, cy] of cornerCoords) {
    const idx = (cy * width + cx) * 4;
    if (data[idx + 3] > 200) {
      opaqueCorners += 1;
      sumR += data[idx];
      sumG += data[idx + 1];
      sumB += data[idx + 2];
    }
  }
  if (opaqueCorners < 2) {
    return false;
  }

  const bgR = sumR / opaqueCorners;
  const bgG = sumG / opaqueCorners;
  const bgB = sumB / opaqueCorners;
  const hardThreshold = 34;
  const softThreshold = 68;

  const colorDist = (idx) => {
    const dr = data[idx] - bgR;
    const dg = data[idx + 1] - bgG;
    const db = data[idx + 2] - bgB;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const enqueue = (x, y) => {
    const p = y * width + x;
    if (visited[p]) return;
    const idx = p * 4;
    if (data[idx + 3] === 0 || colorDist(idx) <= hardThreshold) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < width; x += 1) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const idx = p * 4;
    data[idx + 3] = 0;
    const x = p % width;
    const y = (p - x) / width;

    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < width) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < height) enqueue(x, y + 1);
  }

  // Softly feather 1px fringe pixels adjacent to removed background
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const p = y * width + x;
      if (visited[p]) continue;
      const hasBgNeighbor =
        visited[p - 1] || visited[p + 1] || visited[p - width] || visited[p + width];
      if (!hasBgNeighbor) continue;

      const idx = p * 4;
      const d = colorDist(idx);
      if (d < softThreshold) {
        const factor = Math.max(0, Math.min(1, (d - hardThreshold) / (softThreshold - hardThreshold)));
        data[idx + 3] = Math.round(data[idx + 3] * factor);
      }
    }
  }

  return true;
}

/**
 * Find the tight alpha bounding box of visible pixels.
 */
function findAlphaBounds(data, width, height, alphaThreshold = 8) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = data[(y * width + x) * 4 + 3];
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    throw new Error("Image has no visible opaque pixels after background removal");
  }

  return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * High-quality area-averaged premultiplied-alpha resize from a cropped region
 * onto a 128x128 transparent canvas (horizontally centered, bottom-aligned to baseline).
 */
export function normalizeToCanvas(srcData, srcWidth, srcHeight) {
  const working = new Uint8Array(srcData);
  const bgRemoved = removeOpaqueBackground(working, srcWidth, srcHeight);
  const bounds = findAlphaBounds(working, srcWidth, srcHeight);

  const scale = Math.min(INNER_BOX / bounds.width, INNER_BOX / bounds.height);
  const dstW = Math.max(1, Math.round(bounds.width * scale));
  const dstH = Math.max(1, Math.round(bounds.height * scale));

  // Center horizontally; align bottom to TARGET_SIZE - SAFE_PADDING (consistent ground line)
  const offsetX = Math.floor((TARGET_SIZE - dstW) / 2);
  const offsetY = TARGET_SIZE - SAFE_PADDING - dstH;

  const out = new Uint8Array(TARGET_SIZE * TARGET_SIZE * 4);

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy0 = bounds.minY + (dy / dstH) * bounds.height;
    const sy1 = bounds.minY + ((dy + 1) / dstH) * bounds.height;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(srcHeight - 1, Math.ceil(sy1) - 1);

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx0 = bounds.minX + (dx / dstW) * bounds.width;
      const sx1 = bounds.minX + ((dx + 1) / dstW) * bounds.width;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(srcWidth - 1, Math.ceil(sx1) - 1);

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let totalWeight = 0;

      for (let sy = iy0; sy <= iy1; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const weight = wx * wy;
          const idx = (sy * srcWidth + sx) * 4;
          const a = working[idx + 3] / 255;
          sumR += working[idx] * a * weight;
          sumG += working[idx + 1] * a * weight;
          sumB += working[idx + 2] * a * weight;
          sumA += a * weight;
          totalWeight += weight;
        }
      }

      if (totalWeight > 0 && sumA > 0) {
        const outA = sumA / totalWeight;
        const outIdx = ((offsetY + dy) * TARGET_SIZE + (offsetX + dx)) * 4;
        out[outIdx] = Math.min(255, Math.round(sumR / sumA));
        out[outIdx + 1] = Math.min(255, Math.round(sumG / sumA));
        out[outIdx + 2] = Math.min(255, Math.round(sumB / sumA));
        out[outIdx + 3] = Math.min(255, Math.round(outA * 255));
      }
    }
  }

  return { width: TARGET_SIZE, height: TARGET_SIZE, data: out, bgRemoved, bounds };
}

export function normalizeAllSprites() {
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  mkdirSync(NORMALIZED_DIR, { recursive: true });

  const results = [];
  for (const species of config.species) {
    const rawPath = path.join(RAW_DIR, `${species.key}.png`);
    const outPath = path.join(NORMALIZED_DIR, `${species.key}.png`);

    if (!existsSync(rawPath)) {
      throw new Error(`Missing raw PNG for species "${species.key}": ${rawPath}`);
    }

    const decoded = decodePng(readFileSync(rawPath));
    const normalized = normalizeToCanvas(decoded.data, decoded.width, decoded.height);
    writeFileSync(outPath, encodePng(normalized.width, normalized.height, normalized.data));

    results.push({
      id: species.id,
      key: species.key,
      outPath,
      bgRemoved: normalized.bgRemoved,
    });
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const items = normalizeAllSprites();
  console.log(
    `Normalized ${items.length} sprites to ${TARGET_SIZE}x${TARGET_SIZE} in ${path.relative(REPO_ROOT, NORMALIZED_DIR)}`,
  );
}
