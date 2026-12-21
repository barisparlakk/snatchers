import * as THREE from "three";
import type { RarityId } from "shared";
import { getRarityUniformParams, hexToRgbTuple } from "./creatureShaderConfig";

export interface RarityParticleEmitterSpec {
  readonly id: string;
  readonly rarity: RarityId;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly phaseOffsetSec: number;
}

const PARTICLE_VERTEX_SHADER = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;

uniform float uPixelRatio;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vColor = aColor;
  vAlpha = aAlpha;

  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  float depth = max(1.0, -mvPosition.z);
  gl_PointSize = clamp((aSize * 210.0 * uPixelRatio) / depth, 2.0, 34.0);
}
`;

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;

void main() {
  if (vAlpha <= 0.005) {
    discard;
  }

  // Procedural 4-pointed vinyl sparkle star + soft core
  vec2 p = (gl_PointCoord - vec2(0.5)) * 2.0;
  float dist = length(p);
  if (dist > 1.0) {
    discard;
  }

  float core = exp(-dist * dist * 5.2);
  float crossStar = exp(-abs(p.x) * 8.5) * exp(-abs(p.y) * 2.4)
                  + exp(-abs(p.y) * 8.5) * exp(-abs(p.x) * 2.4);
  float mask = clamp(core * 0.9 + crossStar * 0.55, 0.0, 1.0) * (1.0 - smoothstep(0.72, 1.0, dist));

  float alpha = mask * vAlpha;
  if (alpha <= 0.005) {
    discard;
  }

  gl_FragColor = vec4(vColor * alpha, alpha);
}
`;

interface StoredEmitter {
  rarity: RarityId;
  x: number;
  y: number;
  z: number;
  scale: number;
  phaseOffsetSec: number;
}

/**
 * Single shared `THREE.Points` particle system for all Epic orbiting particles and
 * Legendary rising sparkles in a 3D scene (1 draw call regardless of creature count).
 *
 * Automatically hides and stops updating when `reducedMotion` is enabled.
 */
export class RarityParticleSystem3D {
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly maxParticles: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly positionAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  private readonly sizeAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;
  private readonly emitters = new Map<string, StoredEmitter>();

  private reducedMotion = false;
  private disposed = false;

  constructor(maxParticles = 320, pixelRatio = 1) {
    this.maxParticles = Math.max(16, maxParticles);
    this.positions = new Float32Array(this.maxParticles * 3);
    this.colors = new Float32Array(this.maxParticles * 3);
    this.sizes = new Float32Array(this.maxParticles);
    this.alphas = new Float32Array(this.maxParticles);

    const geometry = new THREE.BufferGeometry();
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    this.colorAttr = new THREE.BufferAttribute(this.colors, 3);
    this.sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);

    this.positionAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);

    geometry.setAttribute("position", this.positionAttr);
    geometry.setAttribute("aColor", this.colorAttr);
    geometry.setAttribute("aSize", this.sizeAttr);
    geometry.setAttribute("aAlpha", this.alphaAttr);
    geometry.setDrawRange(0, 0);

    const material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      uniforms: {
        uPixelRatio: { value: Math.min(2, Math.max(1, pixelRatio)) },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });
    material.customProgramCacheKey = () => "snatchers-rarity-particles-3d";

    this.points = new THREE.Points(geometry, material);
    this.points.name = "rarity-particles-3d";
    this.points.frustumCulled = false;
    this.points.visible = false;
  }

  public setPixelRatio(pixelRatio: number): void {
    if (this.disposed) return;
    this.points.material.uniforms.uPixelRatio.value = Math.min(2, Math.max(1, pixelRatio));
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.points.geometry.setDrawRange(0, 0);
      this.points.visible = false;
    }
  }

  public registerEmitter(spec: RarityParticleEmitterSpec): void {
    if (this.disposed) return;
    const params = getRarityUniformParams(spec.rarity);
    if (!params.hasParticles) {
      this.emitters.delete(spec.id);
      return;
    }
    this.emitters.set(spec.id, {
      rarity: spec.rarity,
      x: spec.x,
      y: spec.y,
      z: spec.z,
      scale: spec.scale,
      phaseOffsetSec: spec.phaseOffsetSec,
    });
  }

  public updateEmitterPosition(id: string, x: number, y: number, z: number): void {
    const existing = this.emitters.get(id);
    if (!existing) return;
    existing.x = x;
    existing.y = y;
    existing.z = z;
  }

  public unregisterEmitter(id: string): void {
    this.emitters.delete(id);
  }

  public clearEmitters(): void {
    this.emitters.clear();
    this.points.geometry.setDrawRange(0, 0);
    this.points.visible = false;
  }

  public getEmitterCount(): number {
    return this.emitters.size;
  }

  /**
   * Recomputes particle positions & twinkle alphas for all active Epic & Legendary emitters.
   */
  public update(elapsedSec: number): void {
    if (this.disposed) return;
    if (this.reducedMotion || this.emitters.size === 0) {
      this.points.geometry.setDrawRange(0, 0);
      this.points.visible = false;
      return;
    }

    let cursor = 0;

    for (const emitter of this.emitters.values()) {
      const rarityParams = getRarityUniformParams(emitter.rarity);
      if (!rarityParams.hasParticles || rarityParams.particleCount <= 0) continue;

      const palette = rarityParams.particleColors;
      const count = rarityParams.particleCount;
      const s = emitter.scale;

      for (let i = 0; i < count && cursor < this.maxParticles; i += 1) {
        const seed = emitter.phaseOffsetSec + i * 1.73205;
        const colorHex = palette[i % palette.length] ?? rarityParams.rimColorHex;
        const rgb = hexToRgbTuple(colorHex);

        let px: number;
        let py: number;
        let pz: number;
        let size: number;
        let alpha: number;

        if (rarityParams.particleMode === "orbit") {
          // Epic: smooth 3D orbiting lavender/purple motes circling the creature
          const angle = elapsedSec * 1.85 + seed + (i * Math.PI * 2) / count;
          const radius = (0.48 + 0.08 * Math.sin(elapsedSec * 2.1 + seed)) * s;
          px = emitter.x + Math.cos(angle) * radius;
          pz = emitter.z + Math.sin(angle) * radius;
          py = emitter.y + (0.48 + 0.22 * Math.sin(angle * 1.5 + seed)) * s;
          const twinkle = 0.65 + 0.35 * Math.sin(elapsedSec * 4.2 + seed * 2.0);
          size = (0.72 + 0.32 * twinkle) * s;
          alpha = 0.45 + 0.5 * twinkle;
        } else {
          // Legendary: rising golden/white sparkles with occasional bright glint
          const cycleSpeed = 0.58 + (i % 3) * 0.14;
          const life = (((elapsedSec * cycleSpeed + seed * 0.37) % 1) + 1) % 1;
          const swirlAngle = seed * 2.4 + life * 3.2;
          const radius = (0.28 + 0.26 * (1 - life * 0.45)) * s;
          px = emitter.x + Math.cos(swirlAngle) * radius;
          pz = emitter.z + Math.sin(swirlAngle) * radius;
          py = emitter.y + (0.12 + life * 1.75) * s;

          const env = Math.sin(life * Math.PI);
          const glint = Math.pow(0.5 + 0.5 * Math.sin(elapsedSec * 6.5 + seed * 3.1), 4);
          size = (0.78 + 0.52 * glint) * s * (0.65 + 0.35 * env);
          alpha = env * (0.42 + 0.58 * glint);
        }

        const i3 = cursor * 3;
        this.positions[i3] = px;
        this.positions[i3 + 1] = py;
        this.positions[i3 + 2] = pz;

        this.colors[i3] = rgb.r;
        this.colors[i3 + 1] = rgb.g;
        this.colors[i3 + 2] = rgb.b;

        this.sizes[cursor] = size;
        this.alphas[cursor] = alpha;
        cursor += 1;
      }
    }

    this.positionAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.points.geometry.setDrawRange(0, cursor);
    this.points.visible = cursor > 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.emitters.clear();
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
