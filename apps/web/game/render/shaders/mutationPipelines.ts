import * as Phaser from "phaser";
import type { MutationId } from "shared";
import { getCanvasMutationTint, MUTATION_VISUALS, PIPELINE_KEYS } from "./constants";
import {
  DIAMOND_MUTATION_FRAG,
  GOLD_MUTATION_FRAG,
  RAINBOW_MUTATION_FRAG,
} from "./shaderSources";

export { DIAMOND_MUTATION_FRAG, GOLD_MUTATION_FRAG, RAINBOW_MUTATION_FRAG };

export class GoldMutationPipeline extends Phaser.Renderer.WebGL.Pipelines.SinglePipeline {
  constructor(game: Phaser.Game) {
    super({
      game,
      name: PIPELINE_KEYS.gold,
      fragShader: GOLD_MUTATION_FRAG,
    });
  }

  override onPreRender(): void {
    this.set1f("uTime", this.game.loop.time * 0.001);
  }
}

export class DiamondMutationPipeline extends Phaser.Renderer.WebGL.Pipelines.SinglePipeline {
  constructor(game: Phaser.Game) {
    super({
      game,
      name: PIPELINE_KEYS.diamond,
      fragShader: DIAMOND_MUTATION_FRAG,
    });
  }

  override onPreRender(): void {
    this.set1f("uTime", this.game.loop.time * 0.001);
  }
}

export class RainbowMutationPipeline extends Phaser.Renderer.WebGL.Pipelines.SinglePipeline {
  constructor(game: Phaser.Game) {
    super({
      game,
      name: PIPELINE_KEYS.rainbow,
      fragShader: RAINBOW_MUTATION_FRAG,
    });
  }

  override onPreRender(): void {
    this.set1f("uTime", this.game.loop.time * 0.001);
  }
}

export function isWebGLRenderer(
  renderer: Phaser.Renderer.Canvas.CanvasRenderer | Phaser.Renderer.WebGL.WebGLRenderer | null | undefined,
): renderer is Phaser.Renderer.WebGL.WebGLRenderer {
  return Boolean(renderer && renderer.type === Phaser.WEBGL && "pipelines" in renderer);
}

/**
 * Idempotently register all creature mutation WebGL pipelines on the given Phaser.Game.
 * Safe no-op when running on the Canvas renderer.
 */
export function registerCreaturePipelines(game: Phaser.Game): boolean {
  const renderer = game.renderer;
  if (!isWebGLRenderer(renderer)) {
    return false;
  }

  const pipelines = renderer.pipelines;
  if (!pipelines.has(PIPELINE_KEYS.gold)) {
    pipelines.add(PIPELINE_KEYS.gold, new GoldMutationPipeline(game));
  }
  if (!pipelines.has(PIPELINE_KEYS.diamond)) {
    pipelines.add(PIPELINE_KEYS.diamond, new DiamondMutationPipeline(game));
  }
  if (!pipelines.has(PIPELINE_KEYS.rainbow)) {
    pipelines.add(PIPELINE_KEYS.rainbow, new RainbowMutationPipeline(game));
  }

  return true;
}

export interface MutationVisualHandle {
  readonly mode: "webgl" | "canvas";
  destroy(): void;
}

/**
 * Apply a creature mutation shader (WebGL) or graceful tint fallback (Canvas) to a sprite.
 */
export function applyMutationVisual(
  scene: Phaser.Scene,
  sprite: Phaser.GameObjects.Sprite,
  mutationId: MutationId,
  options?: { forceCanvasFallback?: boolean; phaseOffsetSec?: number },
): MutationVisualHandle {
  const spec = MUTATION_VISUALS[mutationId];
  const useWebGL = !options?.forceCanvasFallback && registerCreaturePipelines(scene.game);

  // Clear previous pipeline / tint state cleanly
  sprite.clearTint();
  if (isWebGLRenderer(scene.game.renderer)) {
    sprite.resetPipeline();
  }

  if (spec.id === 0) {
    return {
      mode: useWebGL ? "webgl" : "canvas",
      destroy() {},
    };
  }

  if (useWebGL && spec.pipelineKey) {
    sprite.setPipeline(spec.pipelineKey);
    return {
      mode: "webgl",
      destroy() {
        if (sprite.scene && isWebGLRenderer(scene.game.renderer)) {
          sprite.resetPipeline();
        }
      },
    };
  }

  // Graceful Canvas fallback (or explicitly forced fallback)
  const phaseOffset = options?.phaseOffsetSec ?? 0;
  const initialTint = getCanvasMutationTint(mutationId, phaseOffset);
  if (initialTint !== null) {
    sprite.setTint(initialTint);
  }

  if (!spec.animatedCanvasTint) {
    return {
      mode: "canvas",
      destroy() {
        if (sprite.scene) {
          sprite.clearTint();
        }
      },
    };
  }

  const onUpdate = (time: number) => {
    if (!sprite.scene || !sprite.active) return;
    const tint = getCanvasMutationTint(mutationId, time * 0.001 + phaseOffset);
    if (tint !== null) {
      sprite.setTint(tint);
    }
  };

  scene.events.on(Phaser.Scenes.Events.UPDATE, onUpdate);

  return {
    mode: "canvas",
    destroy() {
      scene.events.off(Phaser.Scenes.Events.UPDATE, onUpdate);
      if (sprite.scene) {
        sprite.clearTint();
      }
    },
  };
}
