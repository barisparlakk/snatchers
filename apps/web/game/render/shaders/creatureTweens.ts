import * as Phaser from "phaser";
import type { CreatureMotionMode } from "./constants";

export interface CreatureTweenOptions {
  /** Base resting Y coordinate of the sprite inside its container (default: 0). */
  baseY?: number;
  /** Base uniform scale of the sprite (default: sprite.scaleX). */
  baseScale?: number;
  /** Optional phase offset in ms to desync adjacent creatures. */
  phaseOffsetMs?: number;
}

export interface CreatureMotionController {
  readonly mode: CreatureMotionMode;
  setMode(mode: CreatureMotionMode): void;
  destroy(): void;
}

/**
 * Squash-and-stretch idle bob and carried wobble tweens (ARCHITECTURE.md §9).
 */
export function attachCreatureMotion(
  scene: Phaser.Scene,
  target: Phaser.GameObjects.Sprite,
  initialMode: CreatureMotionMode = "idle",
  options: CreatureTweenOptions = {},
): CreatureMotionController {
  const baseY = options.baseY ?? target.y;
  const baseScale = options.baseScale ?? target.scaleX;
  const phaseOffsetMs = options.phaseOffsetMs ?? 0;

  let currentMode: CreatureMotionMode = initialMode;
  let activeTweens: Phaser.Tweens.Tween[] = [];

  const stopAll = () => {
    for (const tween of activeTweens) {
      tween.stop();
      tween.remove();
    }
    activeTweens = [];

    if (target.scene) {
      target.setScale(baseScale, baseScale);
      target.setY(baseY);
      target.setAngle(0);
    }
  };

  const applyMode = (mode: CreatureMotionMode) => {
    stopAll();
    currentMode = mode;

    if (!target.scene || mode === "static") {
      return;
    }

    if (mode === "idle") {
      // Gentle breathing squash-and-stretch bob
      const bobAmplitude = Math.max(1.5, baseScale * 4.5);
      const squashTween = scene.tweens.add({
        targets: target,
        scaleX: { from: baseScale * 1.045, to: baseScale * 0.965 },
        scaleY: { from: baseScale * 0.955, to: baseScale * 1.04 },
        y: { from: baseY + 1, to: baseY - bobAmplitude },
        duration: 720,
        yoyo: true,
        repeat: -1,
        ease: "Sine.easeInOut",
        delay: phaseOffsetMs % 720,
      });
      activeTweens.push(squashTween);
      return;
    }

    // Carry mode: bouncy wobble overhead while a player runs with the creature
    const carryHop = Math.max(3, baseScale * 9);
    const bounceTween = scene.tweens.add({
      targets: target,
      scaleX: { from: baseScale * 1.09, to: baseScale * 0.92 },
      scaleY: { from: baseScale * 0.91, to: baseScale * 1.09 },
      y: { from: baseY + 2, to: baseY - carryHop },
      duration: 290,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: phaseOffsetMs % 290,
    });

    const tiltTween = scene.tweens.add({
      targets: target,
      angle: { from: -7.5, to: 7.5 },
      duration: 580,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
      delay: phaseOffsetMs % 580,
    });

    activeTweens.push(bounceTween, tiltTween);
  };

  applyMode(initialMode);

  return {
    get mode() {
      return currentMode;
    },
    setMode(mode: CreatureMotionMode) {
      if (mode === currentMode) return;
      applyMode(mode);
    },
    destroy() {
      stopAll();
    },
  };
}
