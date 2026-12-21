import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MUTATIONS, RARITIES, SPECIES, type MutationId } from "shared";
import { RARITY_VISUALS } from "./rarityVisuals";
import {
  CREATURE_BILLBOARD_FRAGMENT_SHADER,
  CREATURE_BILLBOARD_VERTEX_SHADER,
} from "./creatureBillboardShader";
import {
  CREATURE_ALPHA_TEST,
  computeAtlasFrameRect,
  computeCreatureMotionFrame,
  computeShowcaseCameraPose,
  detectReducedMotion,
  getMutationUniformParams,
  getRarityUniformParams,
  hexToRgbTuple,
  resolveDemoBeltMutation,
  resolveDemoPedestalMutation,
} from "./creatureShaderConfig";
import {
  RARITY_AURA_FRAGMENT_SHADER,
  RARITY_AURA_VERTEX_SHADER,
} from "./rarityEffects3d";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../..");

describe("render3d creature shaders & pure config", () => {
  describe("mutation -> uniform mapping", () => {
    it("maps every shared mutation id deterministically to uMutation", () => {
      for (const mutation of MUTATIONS) {
        const params = getMutationUniformParams(mutation.id);
        expect(params.mutationId).toBe(mutation.id);
        expect(params.key).toBe(mutation.key);
        expect(params.uMutation).toBe(mutation.id);
        expect(params.animated).toBe(mutation.id !== 0);
      }
    });
  });

  describe("rarity -> uniform & FX mapping", () => {
    it("defines visual specs for every rarity in game-config", () => {
      for (const rarity of RARITIES) {
        const spec = RARITY_VISUALS[rarity.id];
        expect(spec.id).toBe(rarity.id);
        expect(spec.key).toBe(rarity.key);
        expect(spec.name).toBe(rarity.name);
        expect(spec.badgeHex).toMatch(/^#[0-9a-f]{6}$/i);
      }

      expect(RARITY_VISUALS[0].glowColor).toBeNull();
      expect(RARITY_VISUALS[1].glowColor).toBeTypeOf("number");
      expect(RARITY_VISUALS[2].hasParticles).toBe(true);
      expect(RARITY_VISUALS[3].hasBeam).toBe(true);
    });

    it("matches RARITY_VISUALS across common, rare, epic, and legendary", () => {
      for (const rarity of RARITIES) {
        const params = getRarityUniformParams(rarity.id);
        const spec = RARITY_VISUALS[rarity.id];
        expect(params.rarityId).toBe(rarity.id);
        expect(params.key).toBe(rarity.key);
        expect(params.hasBeam).toBe(spec.hasBeam);
        expect(params.hasParticles).toBe(spec.hasParticles);
        expect(params.hasGlow).toBe(spec.glowColor !== null);
      }

      const common = getRarityUniformParams(0);
      expect(common.hasGlow).toBe(false);
      expect(common.rimStrength).toBe(0);
      expect(common.particleMode).toBe("none");
      expect(common.particleCount).toBe(0);

      const rare = getRarityUniformParams(1);
      expect(rare.hasGlow).toBe(true);
      expect(rare.rimColorHex).toBe(RARITY_VISUALS[1].glowColor);
      expect(rare.rimStrength).toBeGreaterThan(0);
      expect(rare.hasParticles).toBe(false);
      expect(rare.hasBeam).toBe(false);

      const epic = getRarityUniformParams(2);
      expect(epic.hasGlow).toBe(true);
      expect(epic.rimColorHex).toBe(RARITY_VISUALS[2].glowColor);
      expect(epic.particleMode).toBe("orbit");
      expect(epic.particleCount).toBeGreaterThan(0);
      expect(epic.hasBeam).toBe(false);

      const legendary = getRarityUniformParams(3);
      expect(legendary.hasGlow).toBe(true);
      expect(legendary.rimColorHex).toBe(RARITY_VISUALS[3].glowColor);
      expect(legendary.particleMode).toBe("sparkle");
      expect(legendary.particleCount).toBeGreaterThan(0);
      expect(legendary.hasBeam).toBe(true);
    });

    it("converts 24-bit hex colors into normalized RGB tuples", () => {
      expect(hexToRgbTuple(0x000000)).toEqual({ r: 0, g: 0, b: 0 });
      expect(hexToRgbTuple(0xffffff)).toEqual({ r: 1, g: 1, b: 1 });
      const gold = hexToRgbTuple(0xfacc15);
      expect(gold.r).toBeCloseTo(0xfa / 255);
      expect(gold.g).toBeCloseTo(0xcc / 255);
      expect(gold.b).toBeCloseTo(0x15 / 255);
    });
  });

  describe("deterministic demo mutation assignment", () => {
    it("deterministically cycles belt mutations so every 6-spawn window shows gold, diamond, rainbow, and none", () => {
      const seen = new Set<MutationId>();
      for (let idx = -12; idx < 18; idx += 1) {
        const a = resolveDemoBeltMutation(idx);
        const b = resolveDemoBeltMutation(idx);
        expect(a).toBe(b);
        seen.add(a);
      }
      expect(seen).toEqual(new Set<MutationId>([0, 1, 2, 3]));

      // Any consecutive window of 6 belt items includes all 4 mutation states
      for (let start = -6; start <= 6; start += 1) {
        const windowMutations = new Set<MutationId>();
        for (let offset = 0; offset < 6; offset += 1) {
          windowMutations.add(resolveDemoBeltMutation(start + offset));
        }
        expect(windowMutations).toEqual(new Set<MutationId>([0, 1, 2, 3]));
      }
    });

    it("assigns deterministic showcase mutations to arena pedestals", () => {
      expect(resolveDemoPedestalMutation(0, 1)).toBe(1); // gold
      expect(resolveDemoPedestalMutation(1, 0)).toBe(2); // diamond
      expect(resolveDemoPedestalMutation(0, 4)).toBe(3); // rainbow
      expect(resolveDemoPedestalMutation(0, 0)).toBe(0); // none
      // Repeatable
      expect(resolveDemoPedestalMutation(1, 0)).toBe(resolveDemoPedestalMutation(1, 0));
    });
  });

  describe("motion math and reduced-motion switch", () => {
    it("produces grounded squash-and-stretch idle bob, belt rock, and carried wobble", () => {
      const idle = computeCreatureMotionFrame("idle", 0.5, 0, false);
      expect(idle.offsetY).toBeGreaterThan(0);
      expect(idle.scaleX).not.toBe(1);
      expect(idle.scaleY).not.toBe(1);
      expect(idle.rollRad).toBe(0);

      const belt = computeCreatureMotionFrame("belt", 0.5, 0, false);
      expect(belt.offsetY).toBeGreaterThanOrEqual(0);
      expect(belt.rollRad).not.toBe(0);

      const carry = computeCreatureMotionFrame("carry", 0.25, 0, false);
      expect(Math.abs(carry.rollRad)).toBeGreaterThan(0);
      expect(carry.offsetY).toBeGreaterThan(0);
    });

    it("returns static rest pose whenever reducedMotion is true or mode is static", () => {
      for (const mode of ["idle", "belt", "carry", "static"] as const) {
        for (const t of [0, 0.35, 1.2, 4.7]) {
          expect(computeCreatureMotionFrame(mode, t, 1.1, true)).toEqual({
            offsetY: 0,
            scaleX: 1,
            scaleY: 1,
            rollRad: 0,
          });
        }
      }

      expect(computeCreatureMotionFrame("static", 2.5, 0.4, false)).toEqual({
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        rollRad: 0,
      });
    });

    it("detects prefers-reduced-motion cleanly and freezes showcase camera orbit under reduced motion", () => {
      expect(detectReducedMotion(() => ({ matches: true }))).toBe(true);
      expect(detectReducedMotion(() => ({ matches: false }))).toBe(false);
      expect(detectReducedMotion(null)).toBe(false);

      const staticT0 = computeShowcaseCameraPose(0, 1280 / 800, true);
      const staticT10 = computeShowcaseCameraPose(10, 1280 / 800, true);
      expect(staticT10).toEqual(staticT0);

      const orbitT0 = computeShowcaseCameraPose(0, 1280 / 800, false);
      const orbitT4 = computeShowcaseCameraPose(4, 1280 / 800, false);
      expect(orbitT4.azimuthRad).not.toBeCloseTo(orbitT0.azimuthRad);

      // Portrait mobile zooms further back than desktop to keep all 12 columns framed
      const desktop = computeShowcaseCameraPose(0, 1280 / 800, true);
      const mobile = computeShowcaseCameraPose(0, 375 / 667, true);
      const desktopDist = Math.hypot(desktop.x, desktop.y, desktop.z);
      const mobileDist = Math.hypot(mobile.x, mobile.y, mobile.z);
      expect(mobileDist).toBeGreaterThan(desktopDist * 1.4);
    });
  });

  describe("atlas UV mapping & GLSL shader invariants", () => {
    it("keeps canonical creature atlas assets and public mirror synced for all 12 species", () => {
      const spriteSizePx = 128;
      const readPngDimensions = (filePath: string): { width: number; height: number } => {
        const buf = readFileSync(filePath);
        expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(
          true,
        );
        return {
          width: buf.readUInt32BE(16),
          height: buf.readUInt32BE(20),
        };
      };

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
          width: spriteSizePx,
          height: spriteSizePx,
        });

        const frameEntry = atlas.frames[species.key];
        expect(frameEntry?.frame.w).toBe(spriteSizePx);
        expect(frameEntry?.frame.h).toBe(spriteSizePx);

        const byId = atlas.meta.speciesById[String(species.id)];
        expect(byId?.key).toBe(species.key);
        expect(byId?.frame).toBe(species.key);
      }
    });

    it("computes padded non-overlapping UV rects for all 12 species in creatures.json", () => {
      const atlasPath = path.join(REPO_ROOT, "apps/web/public/creatures/creatures.json");
      const atlas = JSON.parse(readFileSync(atlasPath, "utf8")) as {
        frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
        meta: { size: { w: number; h: number } };
      };

      for (const species of SPECIES) {
        const entry = atlas.frames[species.key];
        expect(entry).toBeDefined();
        const rect = computeAtlasFrameRect(entry!.frame, atlas.meta.size);
        expect(rect.u0).toBeGreaterThan(0);
        expect(rect.v0).toBeGreaterThan(0);
        expect(rect.u0 + rect.uSpan).toBeLessThan(1);
        expect(rect.v0 + rect.vSpan).toBeLessThan(1);
        expect(rect.uSpan).toBeGreaterThan(0.2);
        expect(rect.vSpan).toBeGreaterThan(0.3);
      }
    });

    it("keeps single-program mutation billboard shader self-contained and alpha-tested", () => {
      expect(CREATURE_ALPHA_TEST).toBeGreaterThan(0);
      expect(CREATURE_BILLBOARD_VERTEX_SHADER).toContain("uniform float uMutation;");
      expect(CREATURE_BILLBOARD_VERTEX_SHADER).toContain("USE_CREATURE_INSTANCING");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("uniform sampler2D uAtlas;");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("uniform float uTime;");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("uniform float uAlphaTest;");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("uniform float uReducedMotion;");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("discard;");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("applyGoldMutation");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("applyDiamondMutation");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("applyRainbowMutation");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("computeSilhouetteRimMask");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("#include <tonemapping_fragment>");
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).toContain("#include <colorspace_fragment>");
      // Anchored in sprite-local UV so orbiting cameras never cause screen-door swimming
      expect(CREATURE_BILLBOARD_FRAGMENT_SHADER).not.toContain("gl_FragCoord");

      expect(RARITY_AURA_VERTEX_SHADER).toContain("USE_AURA_INSTANCING");
      expect(RARITY_AURA_FRAGMENT_SHADER).toContain("uReducedMotion");
    });
  });
});
