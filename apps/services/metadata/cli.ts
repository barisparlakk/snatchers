import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { encodePng } from "./png.ts";
import {
  DEFAULT_SPRITES_DIR,
  MAX_IMAGE_BYTES,
  createSpriteCache,
  downsampleCardToTile,
  renderContactSheet,
  renderVariantRgba,
} from "./renderImage.ts";
import {
  IMAGE_CACHE_CONTROL,
  IMAGE_CONTENT_TYPE,
  LocalStorage,
  type MetadataStorage,
} from "./storage.ts";
import { variantImagePath } from "./uri.ts";
import { ALL_VARIANTS } from "./variants.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_DIR = path.resolve(__dirname, "../dist/metadata-out");

export interface CliArgs {
  readonly outDir: string;
  readonly contactSheetPath: string;
  readonly tileSize: number;
  readonly spritesDir: string;
}

export interface MetadataBuildSummary {
  readonly outDir: string;
  readonly variantCount: number;
  readonly minBytes: number;
  readonly maxBytes: number;
  readonly totalImageBytes: number;
  readonly contactSheetPath: string;
  readonly contactSheetWidth: number;
  readonly contactSheetHeight: number;
  readonly contactSheetBytes: number;
  readonly elapsedMs: number;
}

export interface RunMetadataBuildOptions {
  readonly outDir: string;
  readonly contactSheetPath?: string;
  readonly tileSize?: number;
  readonly spritesDir?: string;
  readonly storage?: MetadataStorage;
  readonly compressionLevel?: number;
}

function resolveUserPath(rawPath: string, baseDir: string): string {
  return path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(baseDir, rawPath);
}

export function parseCliArgs(
  argv: readonly string[],
  baseDir: string = process.env.INIT_CWD || process.cwd(),
): CliArgs {
  let outDir = DEFAULT_OUT_DIR;
  let contactSheetArg: string | undefined;
  let tileSize = 256;
  let spritesDir = DEFAULT_SPRITES_DIR;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") {
      continue;
    }
    if (arg === "--out") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing value after --out.");
      }
      outDir = resolveUserPath(next, baseDir);
      i += 1;
      continue;
    }
    if (arg.startsWith("--out=")) {
      const val = arg.slice("--out=".length);
      if (!val) {
        throw new Error("Missing value for --out=.");
      }
      outDir = resolveUserPath(val, baseDir);
      continue;
    }
    if (arg === "--contact-sheet") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing value after --contact-sheet.");
      }
      contactSheetArg = resolveUserPath(next, baseDir);
      i += 1;
      continue;
    }
    if (arg.startsWith("--contact-sheet=")) {
      const val = arg.slice("--contact-sheet=".length);
      if (!val) {
        throw new Error("Missing value for --contact-sheet=.");
      }
      contactSheetArg = resolveUserPath(val, baseDir);
      continue;
    }
    if (arg === "--tile-size") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing value after --tile-size.");
      }
      tileSize = Number(next);
      i += 1;
      continue;
    }
    if (arg.startsWith("--tile-size=")) {
      tileSize = Number(arg.slice("--tile-size=".length));
      continue;
    }
    if (arg === "--sprites-dir") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Missing value after --sprites-dir.");
      }
      spritesDir = resolveUserPath(next, baseDir);
      i += 1;
      continue;
    }
    throw new Error(`Unknown CLI argument: ${arg}`);
  }

  if (!Number.isInteger(tileSize) || tileSize <= 0) {
    throw new Error(`Invalid --tile-size: ${String(tileSize)}.`);
  }

  return {
    outDir,
    contactSheetPath: contactSheetArg ?? path.join(outDir, "contact-sheet.png"),
    tileSize,
    spritesDir,
  };
}

/**
 * Renders all 192 deterministic 1024x1024 variant PNGs into storage and writes
 * the full 192-variant contact sheet. Never contacts any external service.
 */
export async function runMetadataBuild(
  options: RunMetadataBuildOptions,
): Promise<MetadataBuildSummary> {
  const startedAt = performance.now();
  const outDir = path.resolve(options.outDir);
  const contactSheetPath = options.contactSheetPath
    ? path.resolve(options.contactSheetPath)
    : path.join(outDir, "contact-sheet.png");
  const tileSize = options.tileSize ?? 256;
  const compressionLevel = options.compressionLevel ?? 6;
  const storage = options.storage ?? new LocalStorage(outDir);
  const spriteCache = createSpriteCache(options.spritesDir ?? DEFAULT_SPRITES_DIR);

  const tiles = new Map<string, Uint8Array>();
  let minBytes = Number.POSITIVE_INFINITY;
  let maxBytes = 0;
  let totalImageBytes = 0;

  for (const variant of ALL_VARIANTS) {
    const frame = renderVariantRgba(variant, { spriteCache });
    const png = encodePng(frame.width, frame.height, frame.rgba, { level: compressionLevel });
    if (png.byteLength > MAX_IMAGE_BYTES) {
      throw new Error(
        `Rendered image "${variant.key}" is ${png.byteLength} bytes, exceeding ${MAX_IMAGE_BYTES} byte limit.`,
      );
    }

    await storage.putObject({
      key: variantImagePath(variant),
      body: png,
      contentType: IMAGE_CONTENT_TYPE,
      cacheControl: IMAGE_CACHE_CONTROL,
    });

    tiles.set(variant.key, downsampleCardToTile(frame.rgba, tileSize));

    if (png.byteLength < minBytes) minBytes = png.byteLength;
    if (png.byteLength > maxBytes) maxBytes = png.byteLength;
    totalImageBytes += png.byteLength;
  }

  const sheet = renderContactSheet({
    tileSize,
    spriteCache,
    precomputedTiles: tiles,
    compressionLevel,
  });

  await mkdir(path.dirname(contactSheetPath), { recursive: true });
  await writeFile(contactSheetPath, sheet.png);

  const elapsedMs = Math.round(performance.now() - startedAt);

  return {
    outDir,
    variantCount: ALL_VARIANTS.length,
    minBytes,
    maxBytes,
    totalImageBytes,
    contactSheetPath,
    contactSheetWidth: sheet.width,
    contactSheetHeight: sheet.height,
    contactSheetBytes: sheet.png.byteLength,
    elapsedMs,
  };
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const summary = await runMetadataBuild({
    outDir: args.outDir,
    contactSheetPath: args.contactSheetPath,
    tileSize: args.tileSize,
    spritesDir: args.spritesDir,
  });

  const avgBytes = Math.round(summary.totalImageBytes / summary.variantCount);
  console.log(
    [
      `Rendered ${summary.variantCount} creature variant PNGs (1024x1024) to ${summary.outDir}`,
      `PNG sizes: min ${formatKiB(summary.minBytes)}, avg ${formatKiB(avgBytes)}, max ${formatKiB(summary.maxBytes)} (limit 400.0 KiB)`,
      `Contact sheet: ${summary.contactSheetPath} (${summary.contactSheetWidth}x${summary.contactSheetHeight}, ${formatKiB(summary.contactSheetBytes)})`,
      `Runtime: ${(summary.elapsedMs / 1000).toFixed(2)}s (${summary.elapsedMs} ms)`,
    ].join("\n"),
  );
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`metadata:build failed: ${message}`);
    process.exitCode = 1;
  });
}
