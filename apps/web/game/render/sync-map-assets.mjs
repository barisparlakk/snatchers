#!/usr/bin/env node

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const sourceDir = path.join(repoRoot, "assets/maps");
const destDir = path.join(repoRoot, "apps/web/public/game");

const MAP_ASSETS = ["arena.tmj", "kenney_topdown_32.png"];

function sha256(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

const checkOnly = process.argv.includes("--check");

if (!checkOnly) {
  mkdirSync(destDir, { recursive: true });
}

let stale = false;

for (const filename of MAP_ASSETS) {
  const srcPath = path.join(sourceDir, filename);
  const dstPath = path.join(destDir, filename);

  if (!existsSync(srcPath)) {
    console.error(`Missing source map asset: ${path.relative(repoRoot, srcPath)}`);
    process.exit(1);
  }

  const srcHash = sha256(srcPath);
  const dstExists = existsSync(dstPath);
  const dstHash = dstExists ? sha256(dstPath) : null;

  if (srcHash !== dstHash) {
    if (checkOnly) {
      console.error(
        `Stale or missing public map asset: ${path.relative(repoRoot, dstPath)} (run node apps/web/game/render/sync-map-assets.mjs)`,
      );
      stale = true;
    } else {
      copyFileSync(srcPath, dstPath);
      console.log(`Synced ${path.relative(repoRoot, dstPath)} (${srcHash.slice(0, 12)})`);
    }
  } else if (!checkOnly) {
    console.log(`Up to date: ${path.relative(repoRoot, dstPath)} (${srcHash.slice(0, 12)})`);
  }
}

if (checkOnly && stale) {
  process.exit(1);
}
