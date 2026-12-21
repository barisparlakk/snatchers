import * as THREE from "three";
import { CONVEYOR_RIDE_DURATION_MS } from "shared";
import type { ArenaContract } from "../../render/types";
import { worldRectToScene } from "../math";
import { createBeltSurfaceTexture } from "../textures";
import type { ResourceBag } from "./resources";

export interface BeltHandle {
  update(deltaMs: number): void;
}

/**
 * Builds the central industrial freight conveyor belt:
 * - matte dark steel bed + support legs
 * - raised side rails with top lip
 * - visible instanced rollers along the bed and outer roller axles
 * - ribbed belt surface with small, subtle painted chevrons (not glowing arrows)
 * - matte entry hopper and exit chute hoods
 */
export function buildBelt(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: { readonly anisotropy: number; readonly shadowsEnabled: boolean },
): BeltHandle {
  const beltRect = worldRectToScene(arena.belt.pxRect, arena.tileSize);
  const beltLengthUnits = arena.belt.lengthPx / arena.tileSize;
  const beltSpeedUnitsPerSec = beltLengthUnits / (CONVEYOR_RIDE_DURATION_MS / 1000);

  // 1. Conveyor steel frame bed
  const bedGeo = resources.trackGeometry(new THREE.BoxGeometry(beltRect.w, 0.2, beltRect.d - 0.08));
  const bedMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x1e1d30,
      roughness: 0.88,
      metalness: 0.22,
    }),
  );
  const bedMesh = new THREE.Mesh(bedGeo, bedMat);
  bedMesh.position.set(beltRect.cx, 0.14, beltRect.cz);
  bedMesh.castShadow = opts.shadowsEnabled;
  bedMesh.receiveShadow = opts.shadowsEnabled;
  scene.add(bedMesh);

  // 2. Side rails (instanced pair for north & south)
  const railGeo = resources.trackGeometry(new THREE.BoxGeometry(beltRect.w + 0.16, 0.3, 0.14));
  const railMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x383652,
      roughness: 0.78,
      metalness: 0.28,
    }),
  );
  const railMesh = new THREE.InstancedMesh(railGeo, railMat, 2);
  railMesh.receiveShadow = opts.shadowsEnabled;

  const dummy = new THREE.Object3D();
  dummy.position.set(beltRect.cx, 0.2, beltRect.z + 0.06);
  dummy.updateMatrix();
  railMesh.setMatrixAt(0, dummy.matrix);

  dummy.position.set(beltRect.cx, 0.2, beltRect.z + beltRect.d - 0.06);
  dummy.updateMatrix();
  railMesh.setMatrixAt(1, dummy.matrix);
  railMesh.instanceMatrix.needsUpdate = true;
  scene.add(railMesh);

  // 3. Support stanchions + visible side-mounted roller nubs along the rails (1 InstancedMesh)
  const rollerCount = Math.max(18, Math.floor(beltRect.w / 0.85));
  const rollerGeo = resources.trackGeometry(
    new THREE.CylinderGeometry(0.085, 0.085, beltRect.d + 0.18, 10),
  );
  rollerGeo.rotateX(Math.PI / 2);
  const rollerMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x565474,
      roughness: 0.62,
      metalness: 0.38,
    }),
  );
  const rollerMesh = new THREE.InstancedMesh(rollerGeo, rollerMat, rollerCount);
  for (let i = 0; i < rollerCount; i += 1) {
    const t = (i + 0.5) / rollerCount;
    const rx = beltRect.x + 0.45 + t * (beltRect.w - 0.9);
    dummy.position.set(rx, 0.17, beltRect.cz);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    rollerMesh.setMatrixAt(i, dummy.matrix);
  }
  rollerMesh.instanceMatrix.needsUpdate = true;
  scene.add(rollerMesh);

  // 4. Support feet beneath the belt frame (1 InstancedMesh)
  const legPairs = Math.max(6, Math.floor(beltRect.w / 4.5));
  const legGeo = resources.trackGeometry(new THREE.BoxGeometry(0.16, 0.16, 0.16));
  const legMesh = new THREE.InstancedMesh(legGeo, bedMat, legPairs * 2);
  let legIdx = 0;
  for (let i = 0; i < legPairs; i += 1) {
    const t = (i + 0.5) / legPairs;
    const lx = beltRect.x + 1.0 + t * (beltRect.w - 2.0);
    dummy.position.set(lx, 0.08, beltRect.z + 0.14);
    dummy.updateMatrix();
    legMesh.setMatrixAt(legIdx++, dummy.matrix);

    dummy.position.set(lx, 0.08, beltRect.z + beltRect.d - 0.14);
    dummy.updateMatrix();
    legMesh.setMatrixAt(legIdx++, dummy.matrix);
  }
  legMesh.instanceMatrix.needsUpdate = true;
  scene.add(legMesh);

  // 5. Moving ribbed dark belt surface with small, subtle painted chevrons
  const beltTex = resources.trackTexture(createBeltSurfaceTexture(opts.anisotropy));
  const surfaceGeo = resources.trackGeometry(
    new THREE.PlaneGeometry(beltRect.w - 0.3, beltRect.d - 0.24),
  );
  surfaceGeo.rotateX(-Math.PI / 2);
  const surfaceMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: beltTex,
      roughness: 0.92,
      metalness: 0.06,
    }),
  );
  const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
  surfaceMesh.position.set(beltRect.cx, 0.285, beltRect.cz);
  surfaceMesh.receiveShadow = opts.shadowsEnabled;
  scene.add(surfaceMesh);

  // 6. Entry hopper hood (left) & exit chute hood (right) as instanced pair
  const hoodGeo = resources.trackGeometry(
    new THREE.BoxGeometry(0.76, 1.02, beltRect.d + 0.24),
  );
  const hoodMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x393852,
      roughness: 0.88,
      metalness: 0.16,
    }),
  );
  const hoodMesh = new THREE.InstancedMesh(hoodGeo, hoodMat, 2);
  hoodMesh.castShadow = opts.shadowsEnabled;
  hoodMesh.receiveShadow = opts.shadowsEnabled;

  // Subtle recessed metallic cap with muted depot amber accent strip
  const trimGeo = resources.trackGeometry(
    new THREE.BoxGeometry(0.8, 0.06, beltRect.d + 0.28),
  );
  const trimMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0xb87e34,
      roughness: 0.82,
      metalness: 0.1,
    }),
  );
  const trimMesh = new THREE.InstancedMesh(trimGeo, trimMat, 2);

  const hoodXs = [beltRect.x + 0.14, beltRect.x + beltRect.w - 0.14];
  for (let i = 0; i < 2; i += 1) {
    dummy.position.set(hoodXs[i], 0.51, beltRect.cz);
    dummy.updateMatrix();
    hoodMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(hoodXs[i], 1.03, beltRect.cz);
    dummy.updateMatrix();
    trimMesh.setMatrixAt(i, dummy.matrix);
  }
  hoodMesh.instanceMatrix.needsUpdate = true;
  trimMesh.instanceMatrix.needsUpdate = true;
  scene.add(hoodMesh, trimMesh);

  const beltWidthUnits = arena.belt.pxRect.w / arena.tileSize;
  const unitsPerRepeat = beltWidthUnits / beltTex.repeat.x;

  return {
    update(deltaMs: number) {
      const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));
      beltTex.offset.x =
        (beltTex.offset.x - (beltSpeedUnitsPerSec * dtSec) / unitsPerRepeat) % 1;
    },
  };
}
