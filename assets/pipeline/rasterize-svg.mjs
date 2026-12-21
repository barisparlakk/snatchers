import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../..");
const CONFIG_PATH = path.join(REPO_ROOT, "packages/shared/game-config.json");
const SVG_DIR = path.join(REPO_ROOT, "assets/creatures/svg");
const RAW_DIR = path.join(REPO_ROOT, "assets/creatures/raw");

const RASTER_SIZE = 512;

export function rasterizeAllSvgs() {
  const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  mkdirSync(RAW_DIR, { recursive: true });

  const results = [];
  for (const species of config.species) {
    const svgPath = path.join(SVG_DIR, `${species.key}.svg`);
    const outPath = path.join(RAW_DIR, `${species.key}.png`);

    if (!existsSync(svgPath)) {
      throw new Error(`Missing source SVG for species "${species.key}": ${svgPath}`);
    }

    execFileSync(
      "pnpm",
      [
        "dlx",
        "@resvg/resvg-js-cli",
        "--no-system-font",
        "--shape-rendering",
        "2",
        "--fit-width",
        String(RASTER_SIZE),
        "--log-level",
        "error",
        svgPath,
        outPath,
      ],
      { stdio: "pipe", cwd: REPO_ROOT },
    );

    results.push({ id: species.id, key: species.key, outPath });
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const items = rasterizeAllSvgs();
  console.log(`Rasterized ${items.length} SVGs to ${path.relative(REPO_ROOT, RAW_DIR)} (${RASTER_SIZE}x${RASTER_SIZE})`);
}
