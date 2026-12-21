import * as Phaser from "phaser";
import type { RarityId } from "shared";
import { FX_TEXTURE_KEYS, RARITY_VISUALS } from "./constants";

/**
 * Generate lightweight procedural textures for rarity glows, sparkle particles,
 * pedestal rings, and legendary gold beams. Works identically in WebGL and Canvas.
 */
export function ensureRarityFxTextures(scene: Phaser.Scene): void {
  const textures = scene.textures;

  if (!textures.exists(FX_TEXTURE_KEYS.glow)) {
    const tex = textures.createCanvas(FX_TEXTURE_KEYS.glow, 128, 128);
    if (tex) {
      const ctx = tex.getContext();
      const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
      grad.addColorStop(0, "rgba(255, 255, 255, 0.95)");
      grad.addColorStop(0.45, "rgba(255, 255, 255, 0.42)");
      grad.addColorStop(0.78, "rgba(255, 255, 255, 0.10)");
      grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
      tex.refresh();
    }
  }

  if (!textures.exists(FX_TEXTURE_KEYS.spark)) {
    const tex = textures.createCanvas(FX_TEXTURE_KEYS.spark, 32, 32);
    if (tex) {
      const ctx = tex.getContext();
      ctx.clearRect(0, 0, 32, 32);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.moveTo(16, 1);
      ctx.quadraticCurveTo(18, 14, 31, 16);
      ctx.quadraticCurveTo(18, 18, 16, 31);
      ctx.quadraticCurveTo(14, 18, 1, 16);
      ctx.quadraticCurveTo(14, 14, 16, 1);
      ctx.closePath();
      ctx.fill();
      tex.refresh();
    }
  }

  if (!textures.exists(FX_TEXTURE_KEYS.beam)) {
    const tex = textures.createCanvas(FX_TEXTURE_KEYS.beam, 96, 256);
    if (tex) {
      const ctx = tex.getContext();
      const hGrad = ctx.createLinearGradient(0, 0, 96, 0);
      hGrad.addColorStop(0, "rgba(255, 240, 140, 0)");
      hGrad.addColorStop(0.32, "rgba(255, 224, 92, 0.42)");
      hGrad.addColorStop(0.5, "rgba(255, 252, 220, 0.92)");
      hGrad.addColorStop(0.68, "rgba(255, 224, 92, 0.42)");
      hGrad.addColorStop(1, "rgba(255, 240, 140, 0)");
      ctx.fillStyle = hGrad;
      ctx.fillRect(0, 0, 96, 256);

      ctx.globalCompositeOperation = "destination-in";
      const vGrad = ctx.createLinearGradient(0, 0, 0, 256);
      vGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
      vGrad.addColorStop(0.28, "rgba(255, 255, 255, 0.72)");
      vGrad.addColorStop(0.86, "rgba(255, 255, 255, 1)");
      vGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = vGrad;
      ctx.fillRect(0, 0, 96, 256);
      ctx.globalCompositeOperation = "source-over";
      tex.refresh();
    }
  }

  if (!textures.exists(FX_TEXTURE_KEYS.ring)) {
    const tex = textures.createCanvas(FX_TEXTURE_KEYS.ring, 128, 64);
    if (tex) {
      const ctx = tex.getContext();
      ctx.save();
      ctx.translate(64, 32);
      ctx.scale(1, 0.5);
      const grad = ctx.createRadialGradient(0, 0, 18, 0, 0, 56);
      grad.addColorStop(0, "rgba(255, 255, 255, 0.12)");
      grad.addColorStop(0.62, "rgba(255, 255, 255, 0.85)");
      grad.addColorStop(0.85, "rgba(255, 255, 255, 0.24)");
      grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      tex.refresh();
    }
  }
}

export interface RarityEffectOptions {
  /** Target visual diameter of the creature sprite in px (default: 64). */
  displaySize?: number;
  /** Compact mode keeps the legendary beam inside tight grid cells (e.g. dev preview matrix). */
  compactBeam?: boolean;
  /** Disable particle emitters if desired (defaults to true for Epic & Legendary). */
  enableParticles?: boolean;
  /** Optional phase offset in ms so neighboring creatures pulse organically. */
  phaseOffsetMs?: number;
}

export interface RarityEffectHandle {
  readonly rarityId: RarityId;
  destroy(): void;
}

/**
 * Attach rarity-specific glow, particles, and gold beam visuals to a creature container.
 * Adds background layers at index 0 (behind the creature sprite) and foreground sparkles on top.
 */
export function attachRarityEffect(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  rarityId: RarityId,
  options: RarityEffectOptions = {},
): RarityEffectHandle {
  const spec = RARITY_VISUALS[rarityId];
  const displaySize = options.displaySize ?? 64;
  const compactBeam = options.compactBeam ?? false;
  const enableParticles = options.enableParticles ?? true;
  const phaseOffsetMs = options.phaseOffsetMs ?? 0;

  const createdObjects: Phaser.GameObjects.GameObject[] = [];
  const createdTweens: Phaser.Tweens.Tween[] = [];

  if (spec.glowColor === null) {
    return {
      rarityId,
      destroy() {},
    };
  }

  ensureRarityFxTextures(scene);

  // 1) Legendary vertical gold beam (behind glow & sprite)
  if (spec.hasBeam) {
    const beamHeight = compactBeam ? displaySize * 1.45 : displaySize * 3.1;
    const beamWidth = displaySize * 0.92;
    const beamY = compactBeam ? -displaySize * 0.14 : -displaySize * 0.95;

    const beam = scene.add
      .image(0, beamY, FX_TEXTURE_KEYS.beam)
      .setDisplaySize(beamWidth, beamHeight)
      .setTint(0xfacc15)
      .setAlpha(0.72)
      .setBlendMode(Phaser.BlendModes.ADD);

    container.addAt(beam, 0);
    createdObjects.push(beam);

    const beamTween = scene.tweens.add({
      targets: beam,
      alpha: { from: 0.48, to: 0.88 },
      scaleX: { from: beam.scaleX * 0.88, to: beam.scaleX * 1.12 },
      duration: 1150,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: phaseOffsetMs % 700,
    });
    createdTweens.push(beamTween);

    const ring = scene.add
      .image(0, displaySize * 0.38, FX_TEXTURE_KEYS.ring)
      .setDisplaySize(displaySize * 1.15, displaySize * 0.42)
      .setTint(0xfde047)
      .setAlpha(0.75)
      .setBlendMode(Phaser.BlendModes.ADD);

    container.addAt(ring, 1);
    createdObjects.push(ring);

    const ringTween = scene.tweens.add({
      targets: ring,
      alpha: { from: 0.5, to: 0.92 },
      scaleX: { from: ring.scaleX * 0.94, to: ring.scaleX * 1.08 },
      duration: 950,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: phaseOffsetMs % 600,
    });
    createdTweens.push(ringTween);
  }

  // 2) Radial rarity aura glow (Rare blue, Epic purple, Legendary gold)
  const glowSize = displaySize * (spec.hasBeam ? 1.55 : spec.hasParticles ? 1.44 : 1.34);
  const glow = scene.add
    .image(0, 0, FX_TEXTURE_KEYS.glow)
    .setDisplaySize(glowSize, glowSize)
    .setTint(spec.glowColor)
    .setAlpha(spec.glowAlpha)
    .setBlendMode(Phaser.BlendModes.ADD);

  container.addAt(glow, spec.hasBeam ? 2 : 0);
  createdObjects.push(glow);

  const glowTween = scene.tweens.add({
    targets: glow,
    alpha: { from: spec.glowAlpha * 0.65, to: Math.min(1, spec.glowAlpha * 1.1) },
    scaleX: { from: glow.scaleX * 0.93, to: glow.scaleX * 1.07 },
    scaleY: { from: glow.scaleY * 0.93, to: glow.scaleY * 1.07 },
    duration: spec.hasBeam ? 900 : 1250,
    yoyo: true,
    repeat: -1,
    ease: "Sine.easeInOut",
    delay: phaseOffsetMs % 850,
  });
  createdTweens.push(glowTween);

  // 3) Rising sparkle particles (Epic purple + Legendary gold)
  if (spec.hasParticles && enableParticles) {
    const spread = displaySize * 0.36;
    const emitter = scene.add.particles(0, displaySize * 0.14, FX_TEXTURE_KEYS.spark, {
      x: { min: -spread, max: spread },
      y: { min: -displaySize * 0.16, max: displaySize * 0.24 },
      speedY: { min: -displaySize * 0.55, max: -displaySize * 0.22 },
      speedX: { min: -10, max: 10 },
      scale: { start: Math.max(0.18, displaySize / 260), end: 0 },
      alpha: { start: 0.95, end: 0 },
      lifespan: spec.hasBeam ? 950 : 1100,
      frequency: spec.hasBeam ? 210 : 320,
      quantity: 1,
      maxParticles: spec.hasBeam ? 7 : 5,
      tint: [...spec.particleColors],
      blendMode: Phaser.BlendModes.ADD,
    });

    container.add(emitter);
    createdObjects.push(emitter);
  }

  return {
    rarityId,
    destroy() {
      for (const tween of createdTweens) {
        tween.stop();
        tween.remove();
      }
      for (const obj of createdObjects) {
        if (obj.scene) {
          obj.destroy();
        }
      }
    },
  };
}

/**
 * Trigger the screen-wide Legendary spawn announcement banner + subtle camera shake
 * described in GAME_DESIGN.md §5 and §14.
 */
export function triggerLegendaryAnnouncement(
  scene: Phaser.Scene,
  speciesName: string,
  mutationName?: string,
): void {
  const width = scene.scale.width;
  const bannerY = Math.max(54, Math.min(92, scene.scale.height * 0.12));

  scene.cameras.main?.shake(180, 0.004);

  const label =
    mutationName && mutationName !== "None"
      ? `LEGENDARY ${mutationName.toUpperCase()} ${speciesName.toUpperCase()} SPAWNED!`
      : `LEGENDARY ${speciesName.toUpperCase()} SPAWNED!`;

  const banner = scene.add.container(width / 2, bannerY - 18).setScrollFactor(0).setDepth(1000);
  const bgWidth = Math.min(width - 32, Math.max(300, label.length * 10.5 + 56));
  const bg = scene.add.graphics();
  bg.fillStyle(0x141926, 0.92);
  bg.fillRoundedRect(-bgWidth / 2, -22, bgWidth, 44, 10);
  bg.lineStyle(2, 0xfacc15, 0.95);
  bg.strokeRoundedRect(-bgWidth / 2, -22, bgWidth, 44, 10);

  const text = scene.add
    .text(0, 0, label, {
      fontFamily: "ui-rounded, 'Avenir Next', system-ui, sans-serif",
      fontSize: "15px",
      fontStyle: "bold",
      color: "#fef08a",
    })
    .setOrigin(0.5);

  banner.add([bg, text]);
  banner.setAlpha(0);

  scene.tweens.add({
    targets: banner,
    alpha: 1,
    y: bannerY,
    duration: 240,
    ease: "Back.easeOut",
    onComplete: () => {
      scene.time.delayedCall(1900, () => {
        if (!banner.scene) return;
        scene.tweens.add({
          targets: banner,
          alpha: 0,
          y: bannerY - 14,
          duration: 280,
          ease: "Sine.easeIn",
          onComplete: () => banner.destroy(),
        });
      });
    },
  });
}
