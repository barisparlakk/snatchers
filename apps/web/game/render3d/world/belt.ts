import * as THREE from "three";
import { CONVEYOR_RIDE_DURATION_MS } from "shared";
import type { ArenaContract } from "../../render/types";
import { worldPxToScene, worldRectToScene } from "../math";
import { createBeltSurfaceTexture } from "../textures";
import type { ResourceBag } from "./resources";

export interface BeltHandle {
  update(deltaMs: number): void;
}

const SURFACE_UNITS_PER_REPEAT = 2;

function setBoxInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  dummy: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
): void {
  dummy.position.set(x, y, z);
  dummy.rotation.set(rotX, rotY, rotZ);
  dummy.scale.set(sx, sy, sz);
  dummy.updateMatrix();
  mesh.setMatrixAt(index, dummy.matrix);
}

/**
 * Builds the central industrial centre-out freight conveyor belt:
 * - matte dark steel bed, raised side rails, instanced rollers and support feet
 * - two outward-moving ribbed belt halves emerging cleanly from `arena.belt.spawnPx`
 *   with stenciled chevrons pointing toward each exit chute
 * - matching exit chutes at both ends with dark recessed chute mouths
 * - compact north-mounted overhead spawn hatch gantry over `arena.belt.spawnPx`
 *   that stays clear of creatures, shipping tags and players from the fixed 55° camera
 */
export function buildBelt(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: { readonly anisotropy: number; readonly shadowsEnabled: boolean },
): BeltHandle {
  const beltRect = worldRectToScene(arena.belt.pxRect, arena.tileSize);
  const spawnScene = worldPxToScene(arena.belt.spawnPx, 0, arena.tileSize);
  const spawnX = spawnScene.x;
  const beltLengthUnits = arena.belt.lengthPx / arena.tileSize;
  const beltSpeedUnitsPerSec = beltLengthUnits / (CONVEYOR_RIDE_DURATION_MS / 1000);

  const dummy = new THREE.Object3D();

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

  dummy.scale.set(1, 1, 1);
  dummy.rotation.set(0, 0, 0);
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
    dummy.scale.set(1, 1, 1);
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
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.position.set(lx, 0.08, beltRect.z + 0.14);
    dummy.updateMatrix();
    legMesh.setMatrixAt(legIdx++, dummy.matrix);

    dummy.position.set(lx, 0.08, beltRect.z + beltRect.d - 0.14);
    dummy.updateMatrix();
    legMesh.setMatrixAt(legIdx++, dummy.matrix);
  }
  legMesh.instanceMatrix.needsUpdate = true;
  scene.add(legMesh);

  // 5. Two outward-moving ribbed belt halves meeting at spawnScene.x.
  //    Right half keeps rotation.y = 0 (+U points right); left half rotates PI around Y
  //    (+U points left). Both sample the exact same U = offset.x at the centre split,
  //    scrolling symmetrically outward with zero texture seam in 1 draw call when symmetric.
  const surfaceMinX = beltRect.x + 0.15;
  const surfaceMaxX = beltRect.x + beltRect.w - 0.15;
  const surfaceD = beltRect.d - 0.24;
  const leftHalfW = Math.max(0.5, spawnX - surfaceMinX);
  const rightHalfW = Math.max(0.5, surfaceMaxX - spawnX);
  const leftHalfCx = surfaceMinX + leftHalfW / 2;
  const rightHalfCx = spawnX + rightHalfW / 2;

  const scrollingTextures: THREE.CanvasTexture[] = [];

  if (Math.abs(leftHalfW - rightHalfW) < 1e-3) {
    const beltTex = resources.trackTexture(
      createBeltSurfaceTexture(opts.anisotropy, rightHalfW / SURFACE_UNITS_PER_REPEAT),
    );
    scrollingTextures.push(beltTex);

    const surfaceGeo = resources.trackGeometry(new THREE.PlaneGeometry(rightHalfW, surfaceD));
    surfaceGeo.rotateX(-Math.PI / 2);
    const surfaceMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: beltTex,
        roughness: 0.92,
        metalness: 0.06,
      }),
    );
    const surfaceMesh = new THREE.InstancedMesh(surfaceGeo, surfaceMat, 2);
    surfaceMesh.receiveShadow = opts.shadowsEnabled;

    // Right half (+X outward)
    dummy.position.set(rightHalfCx, 0.285, beltRect.cz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    surfaceMesh.setMatrixAt(0, dummy.matrix);

    // Left half (-X outward via 180 deg Y rotation)
    dummy.position.set(leftHalfCx, 0.285, beltRect.cz);
    dummy.rotation.set(0, Math.PI, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    surfaceMesh.setMatrixAt(1, dummy.matrix);
    surfaceMesh.instanceMatrix.needsUpdate = true;
    scene.add(surfaceMesh);
  } else {
    const rightTex = resources.trackTexture(
      createBeltSurfaceTexture(opts.anisotropy, rightHalfW / SURFACE_UNITS_PER_REPEAT),
    );
    const leftTex = resources.trackTexture(
      createBeltSurfaceTexture(opts.anisotropy, leftHalfW / SURFACE_UNITS_PER_REPEAT),
    );
    scrollingTextures.push(rightTex, leftTex);

    const rightGeo = resources.trackGeometry(new THREE.PlaneGeometry(rightHalfW, surfaceD));
    rightGeo.rotateX(-Math.PI / 2);
    const rightMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: rightTex,
        roughness: 0.92,
        metalness: 0.06,
      }),
    );
    const rightMesh = new THREE.Mesh(rightGeo, rightMat);
    rightMesh.position.set(rightHalfCx, 0.285, beltRect.cz);
    rightMesh.receiveShadow = opts.shadowsEnabled;

    const leftGeo = resources.trackGeometry(new THREE.PlaneGeometry(leftHalfW, surfaceD));
    leftGeo.rotateX(-Math.PI / 2);
    const leftMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: leftTex,
        roughness: 0.92,
        metalness: 0.06,
      }),
    );
    const leftMesh = new THREE.Mesh(leftGeo, leftMat);
    leftMesh.position.set(leftHalfCx, 0.285, beltRect.cz);
    leftMesh.rotation.y = Math.PI;
    leftMesh.receiveShadow = opts.shadowsEnabled;

    scene.add(rightMesh, leftMesh);
  }

  // 6. Matching exit chute hoods at both ends (left & right)
  const hoodW = 0.78;
  const hoodH = 1.04;
  const hoodD = beltRect.d + 0.26;
  const hoodGeo = resources.trackGeometry(new THREE.BoxGeometry(hoodW, hoodH, hoodD));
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

  const leftHoodX = beltRect.x + 0.14;
  const rightHoodX = beltRect.x + beltRect.w - 0.14;
  const hoodXs = [leftHoodX, rightHoodX];
  for (let i = 0; i < 2; i += 1) {
    dummy.position.set(hoodXs[i], hoodH / 2, beltRect.cz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    hoodMesh.setMatrixAt(i, dummy.matrix);
  }
  hoodMesh.instanceMatrix.needsUpdate = true;
  scene.add(hoodMesh);

  // 7. Shared unit box for instanced matte depot amber trims & spawn-hatch framing
  const unitBoxGeo = resources.trackGeometry(new THREE.BoxGeometry(1, 1, 1));

  // Muted depot amber trims: 2 exit chute caps + 1 front hatch safety band + 2 centre rail ticks
  const trimMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0xb87e34,
      roughness: 0.86,
      metalness: 0.08,
    }),
  );
  const trimMesh = new THREE.InstancedMesh(unitBoxGeo, trimMat, 5);
  setBoxInstance(trimMesh, 0, dummy, leftHoodX, hoodH + 0.03, beltRect.cz, hoodW + 0.04, 0.06, hoodD + 0.04);
  setBoxInstance(trimMesh, 1, dummy, rightHoodX, hoodH + 0.03, beltRect.cz, hoodW + 0.04, 0.06, hoodD + 0.04);
  setBoxInstance(trimMesh, 2, dummy, spawnX, 2.53, beltRect.cz + 0.435, 1.24, 0.055, 0.03);
  setBoxInstance(trimMesh, 3, dummy, spawnX, 0.355, beltRect.z + 0.06, 0.24, 0.024, 0.15);
  setBoxInstance(trimMesh, 4, dummy, spawnX, 0.355, beltRect.z + beltRect.d - 0.06, 0.24, 0.024, 0.15);
  trimMesh.instanceMatrix.needsUpdate = true;
  scene.add(trimMesh);

  // 8. Dark recessed mouths: inward openings on both exit chutes + underside opening of centre spawn hatch
  const mouthMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x111020,
      roughness: 0.98,
      metalness: 0.0,
    }),
  );
  const chuteMouthMesh = new THREE.InstancedMesh(unitBoxGeo, mouthMat, 3);
  setBoxInstance(
    chuteMouthMesh,
    0,
    dummy,
    leftHoodX + hoodW / 2 - 0.005,
    0.61,
    beltRect.cz,
    0.05,
    0.64,
    beltRect.d - 0.18,
  );
  setBoxInstance(
    chuteMouthMesh,
    1,
    dummy,
    rightHoodX - hoodW / 2 + 0.005,
    0.61,
    beltRect.cz,
    0.05,
    0.64,
    beltRect.d - 0.18,
  );
  setBoxInstance(chuteMouthMesh, 2, dummy, spawnX, 2.355, beltRect.cz, 0.86, 0.028, 0.6);
  chuteMouthMesh.instanceMatrix.needsUpdate = true;
  scene.add(chuteMouthMesh);

  // 9. Compact centre spawn-hatch gantry mounted on the north side of the belt so nothing
  //    stands between the fixed 55-deg south camera and creatures, shipping tags, or players.
  const stanchionZ = beltRect.z - 0.12;
  const stanchionHalfSpanX = 0.52;
  const armLengthZ = beltRect.cz - stanchionZ + 0.14;
  const armCenterZ = (stanchionZ + beltRect.cz) / 2;

  const gantryFrameMesh = new THREE.InstancedMesh(unitBoxGeo, railMat, 10);
  gantryFrameMesh.receiveShadow = opts.shadowsEnabled;

  // Twin north stanchion posts
  setBoxInstance(gantryFrameMesh, 0, dummy, spawnX - stanchionHalfSpanX, 1.31, stanchionZ, 0.13, 2.62, 0.15);
  setBoxInstance(gantryFrameMesh, 1, dummy, spawnX + stanchionHalfSpanX, 1.31, stanchionZ, 0.13, 2.62, 0.15);
  // Bolted foot pads
  setBoxInstance(gantryFrameMesh, 2, dummy, spawnX - stanchionHalfSpanX, 0.04, stanchionZ, 0.26, 0.08, 0.28);
  setBoxInstance(gantryFrameMesh, 3, dummy, spawnX + stanchionHalfSpanX, 0.04, stanchionZ, 0.26, 0.08, 0.28);
  // Overhead cantilever arms reaching south to the drop hatch
  setBoxInstance(gantryFrameMesh, 4, dummy, spawnX - stanchionHalfSpanX, 2.6, armCenterZ, 0.12, 0.12, armLengthZ);
  setBoxInstance(gantryFrameMesh, 5, dummy, spawnX + stanchionHalfSpanX, 2.6, armCenterZ, 0.12, 0.12, armLengthZ);
  // Diagonal knee braces tucked strictly north of belt centre
  setBoxInstance(gantryFrameMesh, 6, dummy, spawnX - stanchionHalfSpanX, 2.32, stanchionZ + 0.25, 0.09, 0.09, 0.68, -Math.PI / 4);
  setBoxInstance(gantryFrameMesh, 7, dummy, spawnX + stanchionHalfSpanX, 2.32, stanchionZ + 0.25, 0.09, 0.09, 0.68, -Math.PI / 4);
  // North rail tie-bar between stanchions
  setBoxInstance(gantryFrameMesh, 8, dummy, spawnX, 0.24, stanchionZ, stanchionHalfSpanX * 2 + 0.14, 0.14, 0.14);
  // Flush centre belt split divider bar where the two opposing tracks emerge
  setBoxInstance(gantryFrameMesh, 9, dummy, spawnX, 0.289, beltRect.cz, 0.1, 0.012, surfaceD);
  gantryFrameMesh.instanceMatrix.needsUpdate = true;
  scene.add(gantryFrameMesh);

  // 10. Overhead spawn hatch housing + chamfered drop funnel collar (matte dark depot steel,
  //     calibrated for proximity to the centre sodium lamp and kept shadow-free so the warm
  //     lamp pool illuminates dropping creatures cleanly).
  const hatchHoodMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x2a2940,
      roughness: 0.92,
      metalness: 0.14,
    }),
  );
  const hatchHoodGeo = resources.trackGeometry(new THREE.BoxGeometry(1.22, 0.22, 0.86));
  const hatchHoodMesh = new THREE.Mesh(hatchHoodGeo, hatchHoodMat);
  hatchHoodMesh.position.set(spawnX, 2.59, beltRect.cz);
  hatchHoodMesh.receiveShadow = opts.shadowsEnabled;
  scene.add(hatchHoodMesh);

  const hatchFunnelGeo = resources.trackGeometry(new THREE.CylinderGeometry(0.6, 0.48, 0.12, 4));
  hatchFunnelGeo.rotateY(Math.PI / 4);
  const hatchFunnelMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x201f34,
      roughness: 0.94,
      metalness: 0.16,
    }),
  );
  const hatchFunnelMesh = new THREE.Mesh(hatchFunnelGeo, hatchFunnelMat);
  hatchFunnelMesh.position.set(spawnX, 2.42, beltRect.cz);
  hatchFunnelMesh.scale.set(1.36, 1, 0.96);
  scene.add(hatchFunnelMesh);

  return {
    update(deltaMs: number) {
      const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));
      const deltaU = (beltSpeedUnitsPerSec * dtSec) / SURFACE_UNITS_PER_REPEAT;
      for (const tex of scrollingTextures) {
        tex.offset.x = (((tex.offset.x - deltaU) % 1) + 1) % 1;
      }
    },
  };
}
