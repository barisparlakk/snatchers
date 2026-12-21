import * as THREE from "three";
import { DEPOT_COLORS } from "../../render/palette";
import type { ArenaContract } from "../../render/types";
import { worldRectToScene } from "../math";
import { createLampGlowTexture } from "../textures";
import type { ResourceBag } from "./resources";

/**
 * Builds proper low-poly sodium street-lamp posts along the conveyor belt:
 * - base plinth + thin tapered dark-slate metal pole
 * - angled gooseneck arm reaching out over the belt
 * - angled fixture shroud with clearly visible warm emissive sodium bulb + subtle glow halo
 * - warm sodium SpotLights (#FFB23F) casting soft amber pools onto belt & nearby asphalt
 */
export function buildLamps(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: { readonly shadowsEnabled: boolean },
): void {
  const beltRect = worldRectToScene(arena.belt.pxRect, arena.tileSize);
  const lampCount = 5;
  const marginX = 3.0;
  const spanX = beltRect.w - marginX * 2;
  const poleZ = beltRect.z - 0.65;
  const poleHeight = 3.45;

  // Base flange, slender pole, angled gooseneck arm, fixture shroud, visible emissive diffuser
  const baseGeo = resources.trackGeometry(new THREE.CylinderGeometry(0.13, 0.17, 0.14, 8));
  const poleGeo = resources.trackGeometry(
    new THREE.CylinderGeometry(0.055, 0.078, poleHeight, 8),
  );
  const armGeo = resources.trackGeometry(new THREE.CylinderGeometry(0.042, 0.048, 1.0, 8));
  armGeo.rotateX(Math.PI / 2 - 0.34);
  const hoodGeo = resources.trackGeometry(new THREE.CylinderGeometry(0.16, 0.28, 0.13, 8));
  const bulbGeo = resources.trackGeometry(new THREE.SphereGeometry(0.16, 10, 8));
  bulbGeo.scale(1.15, 0.62, 1.35);

  // Subtle soft glow plane facing the ~55 deg camera right around the lamp diffuser
  const glowTex = resources.trackTexture(createLampGlowTexture());
  const glowGeo = resources.trackGeometry(new THREE.PlaneGeometry(1.15, 1.15));

  const metalMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x5c5a78,
      roughness: 0.68,
      metalness: 0.32,
    }),
  );
  const bulbMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0xfff4d6,
      emissive: DEPOT_COLORS.sodium,
      emissiveIntensity: 3.2,
      roughness: 0.25,
      metalness: 0.0,
    }),
  );
  const glowMat = resources.trackMaterial(
    new THREE.MeshBasicMaterial({
      map: glowTex,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );

  const baseMesh = new THREE.InstancedMesh(baseGeo, metalMat, lampCount);
  const poleMesh = new THREE.InstancedMesh(poleGeo, metalMat, lampCount);
  const armMesh = new THREE.InstancedMesh(armGeo, metalMat, lampCount);
  const hoodMesh = new THREE.InstancedMesh(hoodGeo, metalMat, lampCount);
  const bulbMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, lampCount);
  const glowMesh = new THREE.InstancedMesh(glowGeo, glowMat, lampCount);

  poleMesh.castShadow = opts.shadowsEnabled;

  const dummy = new THREE.Object3D();

  for (let i = 0; i < lampCount; i += 1) {
    const t = i / (lampCount - 1);
    const lx = beltRect.x + marginX + t * spanX;
    const headZ = poleZ + 0.98;
    const headY = poleHeight + 0.18;

    dummy.rotation.set(0, 0, 0);
    dummy.position.set(lx, 0.07, poleZ);
    dummy.updateMatrix();
    baseMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(lx, poleHeight / 2, poleZ);
    dummy.updateMatrix();
    poleMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(lx, poleHeight + 0.06, poleZ + 0.45);
    dummy.updateMatrix();
    armMesh.setMatrixAt(i, dummy.matrix);

    // Tilt fixture slightly toward camera (+Z) so the glowing sodium diffuser reads clearly
    dummy.rotation.set(0.28, 0, 0);
    dummy.position.set(lx, headY, headZ);
    dummy.updateMatrix();
    hoodMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(lx, headY - 0.08, headZ + 0.09);
    dummy.updateMatrix();
    bulbMesh.setMatrixAt(i, dummy.matrix);

    // Soft glow disc tilted to face the fixed 55-deg diorama camera
    dummy.rotation.set(-((55 * Math.PI) / 180), 0, 0);
    dummy.position.set(lx, headY - 0.1, headZ + 0.12);
    dummy.updateMatrix();
    glowMesh.setMatrixAt(i, dummy.matrix);

    // Warm sodium SpotLight casting soft amber pools onto belt and nearby asphalt
    const spot = new THREE.SpotLight(
      DEPOT_COLORS.sodium,
      64,
      16.5,
      Math.PI / 2.35,
      0.86,
      1.45,
    );
    spot.position.set(lx, headY - 0.12, headZ);
    spot.target.position.set(lx, 0, beltRect.cz + 0.65);

    // 3 shadow-casting lamps in high quality, 0 in low quality
    const castsShadow = opts.shadowsEnabled && (i === 0 || i === 2 || i === 4);
    spot.castShadow = castsShadow;
    if (castsShadow) {
      spot.shadow.mapSize.set(512, 512);
      spot.shadow.bias = -0.0012;
      spot.shadow.normalBias = 0.03;
      spot.shadow.camera.near = 0.8;
      spot.shadow.camera.far = 17;
    }

    scene.add(spot);
    scene.add(spot.target);
  }

  baseMesh.instanceMatrix.needsUpdate = true;
  poleMesh.instanceMatrix.needsUpdate = true;
  armMesh.instanceMatrix.needsUpdate = true;
  hoodMesh.instanceMatrix.needsUpdate = true;
  bulbMesh.instanceMatrix.needsUpdate = true;
  glowMesh.instanceMatrix.needsUpdate = true;

  scene.add(baseMesh, poleMesh, armMesh, hoodMesh, bulbMesh, glowMesh);
}
