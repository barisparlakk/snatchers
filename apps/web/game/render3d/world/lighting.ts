import * as THREE from "three";
import { DEPOT_COLORS } from "../../render/palette";

/**
 * Configures the WebGL renderer for night-shift diorama fidelity:
 * ACES filmic tone mapping and sRGB output so sodium pools stay warm
 * and asphalt reads dark grey-violet (#26253F) instead of electric blue.
 */
export function configureRendererOutput(
  renderer: THREE.WebGLRenderer,
  lowQuality: boolean,
): void {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = !lowQuality;
  if (!lowQuality) {
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }
}

/**
 * Installs the night-shift depot ambient atmosphere calibrated for ACES filmic output:
 * - deep ink-violet void + gentle distance fog
 * - dim hemisphere light (low-saturation ink-violet sky over asphalt ground)
 * - restrained near-neutral overhead moonlight for clean matte plane separation
 */
export function buildLighting(scene: THREE.Scene): void {
  scene.background = new THREE.Color(DEPOT_COLORS.ink);
  scene.fog = new THREE.Fog(DEPOT_COLORS.ink, 54, 114);

  // Calibrated dim hemisphere light: desaturated ink-violet sky + asphalt ground
  // so unlit asphalt floor renders right around #26253F (RGB 38, 37, 63) under ACES.
  const hemi = new THREE.HemisphereLight(0xa09ec0, DEPOT_COLORS.asphalt, 1.8);
  scene.add(hemi);

  // Soft overhead moon fill in near-neutral cool white for matte wall/prop shading
  const moon = new THREE.DirectionalLight(0xe4e3ee, 1.35);
  moon.position.set(20, 38, 22);
  scene.add(moon);
}
