import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MUTATIONS, RARITIES, SPECIES } from "shared";
import {
  CREATURE_SPRITE_SIZE_PX,
  MUTATION_VISUALS,
  PIPELINE_KEYS,
  RARITY_VISUALS,
  getCanvasMutationTint,
  getSpeciesFrameKey,
  hsvToHex,
} from "./constants";
import {
  DIAMOND_MUTATION_FRAG,
  GOLD_MUTATION_FRAG,
  RAINBOW_MUTATION_FRAG,
} from "./shaderSources";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../..");

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe("creature art pipeline outputs", () => {
  it("packs all 12 game-config species into 128x128 normalized PNGs and a 512x384 atlas", () => {
    const atlasPath = path.join(REPO_ROOT, "assets/creatures/creatures.json");
    const sheetPath = path.join(REPO_ROOT, "assets/creatures/creatures.png");
    const publicAtlasPath = path.join(REPO_ROOT, "apps/web/public/creatures/creatures.json");
    const publicSheetPath = path.join(REPO_ROOT, "apps/web/public/creatures/creatures.png");
    const refSheetPath = path.join(REPO_ROOT, "assets/creatures/reference-sheet.png");

    expect(existsSync(atlasPath)).toBe(true);
    expect(existsSync(sheetPath)).toBe(true);
    expect(existsSync(publicAtlasPath)).toBe(true);
    expect(existsSync(publicSheetPath)).toBe(true);
    expect(existsSync(refSheetPath)).toBe(true);

    // Public mirror matches canonical asset output byte-for-byte
    expect(readFileSync(publicAtlasPath).equals(readFileSync(atlasPath))).toBe(true);
    expect(readFileSync(publicSheetPath).equals(readFileSync(sheetPath))).toBe(true);

    expect(readPngDimensions(sheetPath)).toEqual({ width: 512, height: 384 });

    const atlas = JSON.parse(readFileSync(atlasPath, "utf8")) as {
      frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
      meta: { speciesById: Record<string, { id: number; key: string; frame: string }> };
    };

    expect(Object.keys(atlas.frames)).toHaveLength(SPECIES.length);

    for (const species of SPECIES) {
      const normalizedPath = path.join(
        REPO_ROOT,
        "assets/creatures/normalized",
        `${species.key}.png`,
      );
      expect(existsSync(normalizedPath)).toBe(true);
      expect(readPngDimensions(normalizedPath)).toEqual({
        width: CREATURE_SPRITE_SIZE_PX,
        height: CREATURE_SPRITE_SIZE_PX,
      });

      const frameEntry = atlas.frames[species.key];
      expect(frameEntry).toBeDefined();
      expect(frameEntry?.frame.w).toBe(CREATURE_SPRITE_SIZE_PX);
      expect(frameEntry?.frame.h).toBe(CREATURE_SPRITE_SIZE_PX);

      const byId = atlas.meta.speciesById[String(species.id)];
      expect(byId?.key).toBe(species.key);
      expect(byId?.frame).toBe(species.key);
      expect(getSpeciesFrameKey(species.id)).toBe(species.key);
      expect(getSpeciesFrameKey(species.key)).toBe(species.key);
    }
  });
});

describe("creature shaders, rarity specs and Canvas fallbacks", () => {
  it("defines visual specs for every rarity and mutation in game-config", () => {
    for (const rarity of RARITIES) {
      const spec = RARITY_VISUALS[rarity.id];
      expect(spec.key).toBe(rarity.key);
      expect(spec.name).toBe(rarity.name);
    }

    expect(RARITY_VISUALS[0].glowColor).toBeNull();
    expect(RARITY_VISUALS[1].glowColor).toBeTypeOf("number");
    expect(RARITY_VISUALS[2].hasParticles).toBe(true);
    expect(RARITY_VISUALS[3].hasBeam).toBe(true);

    for (const mutation of MUTATIONS) {
      const spec = MUTATION_VISUALS[mutation.id];
      expect(spec.key).toBe(mutation.key);
      expect(spec.name).toBe(mutation.name);
    }

    expect(MUTATION_VISUALS[0].pipelineKey).toBeNull();
    expect(MUTATION_VISUALS[1].pipelineKey).toBe(PIPELINE_KEYS.gold);
    expect(MUTATION_VISUALS[2].pipelineKey).toBe(PIPELINE_KEYS.diamond);
    expect(MUTATION_VISUALS[3].pipelineKey).toBe(PIPELINE_KEYS.rainbow);
  });

  it("provides valid Phaser SinglePipeline fragment shaders with time uniform and alpha handling", () => {
    for (const shader of [GOLD_MUTATION_FRAG, DIAMOND_MUTATION_FRAG, RAINBOW_MUTATION_FRAG]) {
      expect(shader).toContain("uniform sampler2D uMainSampler;");
      expect(shader).toContain("uniform float uTime;");
      expect(shader).toContain("varying vec2 outTexCoord;");
      expect(shader).toContain("gl_FragColor");
      expect(shader).toContain("outTint.a");
    }
  });

  it("computes deterministic Canvas fallback tints including smooth rainbow cycling", () => {
    expect(getCanvasMutationTint(0, 0)).toBeNull();
    expect(getCanvasMutationTint(1, 0)).toBe(0xffd24c);
    expect(getCanvasMutationTint(2, 0)).toBe(0x9beeff);

    const t0 = getCanvasMutationTint(3, 0);
    const t1 = getCanvasMutationTint(3, 0.75);
    const t2 = getCanvasMutationTint(3, 1.5);
    expect(t0).toBeTypeOf("number");
    expect(t1).toBeTypeOf("number");
    expect(t2).toBeTypeOf("number");
    expect(t0).not.toBe(t1);
    expect(t1).not.toBe(t2);

    expect(hsvToHex(0, 1, 1)).toBe(0xff0000);
    expect(hsvToHex(1 / 3, 1, 1)).toBe(0x00ff00);
    expect(hsvToHex(2 / 3, 1, 1)).toBe(0x0000ff);
  });
});
