import { rasterizeAllSvgs } from "./rasterize-svg.mjs";
import { normalizeAllSprites } from "./normalize.mjs";
import { packCreatureAtlas } from "./pack-atlas.mjs";

const skipRasterize = process.argv.includes("--skip-rasterize");

if (!skipRasterize) {
  const rasterized = rasterizeAllSvgs();
  console.log(`[1/3] Rasterized ${rasterized.length} SVGs at 512x512`);
} else {
  console.log("[1/3] Skipped SVG rasterization (--skip-rasterize)");
}

const normalized = normalizeAllSprites();
console.log(`[2/3] Normalized ${normalized.length} sprites to 128x128 RGBA PNG`);

const packed = packCreatureAtlas();
console.log(
  `[3/3] Packed ${packed.frameCount} sprites into ${packed.width}x${packed.height} atlas + reference sheet + apps/web/public/creatures/`,
);
