import * as THREE from "three";
import type { ArenaContract } from "../../render/types";
import { worldRectToScene } from "../math";
import {
  createChainLinkTexture,
  createCrateTexture,
  createDrainGrateTexture,
} from "../textures";
import type { ResourceBag } from "./resources";
import { WALL_HEIGHT } from "./walls";

interface FenceSegmentSpec {
  readonly x: number;
  readonly z: number;
  readonly length: number;
  readonly rotY: number;
}

interface CrateSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly size: number;
  readonly rotY: number;
}

/**
 * Builds optional matte night-depot diorama props from instanced primitives:
 * - Chain-link fence segments mounted atop perimeter walls (never blocking walkable paths)
 * - Wooden shipping crates stacked outside the outer perimeter walls
 * - Flush floor drain grates on the asphalt near doorways and the belt
 */
export function buildProps(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: { readonly anisotropy: number; readonly shadowsEnabled: boolean },
): void {
  const dummy = new THREE.Object3D();

  // 1. Chain-link fence runs mounted along the outer perimeter walls (top/bottom/left/right)
  // Positioned directly over the non-walkable perimeter wall tiles (y=0.5, y=39.5, x=0.5, x=59.5)
  const fenceHeight = 1.05;
  const fenceBaseY = WALL_HEIGHT;
  const fenceSegments: FenceSegmentSpec[] = [];

  // North & south perimeter fences in 6-tile bays
  for (let x = 4; x <= arena.widthTiles - 4; x += 6) {
    fenceSegments.push({ x, z: 0.5, length: 6, rotY: 0 });
    fenceSegments.push({ x, z: arena.heightTiles - 0.5, length: 6, rotY: 0 });
  }
  // West & east perimeter fences in 6-tile bays
  for (let z = 4; z <= arena.heightTiles - 4; z += 6) {
    fenceSegments.push({ x: 0.5, z, length: 6, rotY: Math.PI / 2 });
    fenceSegments.push({ x: arena.widthTiles - 0.5, z, length: 6, rotY: Math.PI / 2 });
  }

  const fenceTex = resources.trackTexture(createChainLinkTexture(opts.anisotropy));
  const fencePanelGeo = resources.trackGeometry(new THREE.PlaneGeometry(1, fenceHeight));
  const fencePanelMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: fenceTex,
      transparent: true,
      alphaTest: 0.25,
      side: THREE.DoubleSide,
      roughness: 0.82,
      metalness: 0.28,
    }),
  );
  const fencePanelMesh = new THREE.InstancedMesh(
    fencePanelGeo,
    fencePanelMat,
    fenceSegments.length,
  );

  const railGeo = resources.trackGeometry(new THREE.BoxGeometry(1, 0.055, 0.055));
  const postGeo = resources.trackGeometry(
    new THREE.CylinderGeometry(0.042, 0.046, fenceHeight + 0.08, 6),
  );
  const fenceMetalMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x4d4b69,
      roughness: 0.78,
      metalness: 0.32,
    }),
  );

  const fenceRailMesh = new THREE.InstancedMesh(railGeo, fenceMetalMat, fenceSegments.length);
  const fencePostMesh = new THREE.InstancedMesh(postGeo, fenceMetalMat, fenceSegments.length * 2);

  let postIdx = 0;
  for (let i = 0; i < fenceSegments.length; i += 1) {
    const seg = fenceSegments[i];
    dummy.position.set(seg.x, fenceBaseY + fenceHeight / 2, seg.z);
    dummy.rotation.set(0, seg.rotY, 0);
    dummy.scale.set(seg.length, 1, 1);
    dummy.updateMatrix();
    fencePanelMesh.setMatrixAt(i, dummy.matrix);

    dummy.position.set(seg.x, fenceBaseY + fenceHeight, seg.z);
    dummy.updateMatrix();
    fenceRailMesh.setMatrixAt(i, dummy.matrix);

    const half = seg.length / 2;
    const dx = Math.cos(seg.rotY) * half;
    const dz = -Math.sin(seg.rotY) * half;
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.position.set(seg.x - dx, fenceBaseY + fenceHeight / 2, seg.z - dz);
    dummy.updateMatrix();
    fencePostMesh.setMatrixAt(postIdx++, dummy.matrix);

    dummy.position.set(seg.x + dx, fenceBaseY + fenceHeight / 2, seg.z + dz);
    dummy.updateMatrix();
    fencePostMesh.setMatrixAt(postIdx++, dummy.matrix);
  }
  fencePanelMesh.instanceMatrix.needsUpdate = true;
  fenceRailMesh.instanceMatrix.needsUpdate = true;
  fencePostMesh.instanceMatrix.needsUpdate = true;
  scene.add(fencePanelMesh, fenceRailMesh, fencePostMesh);

  // 2. Wooden shipping crates stacked outside the outer perimeter walls (non-walkable apron)
  const crateSpecs: CrateSpec[] = [
    // North outer apron (visible behind top bases)
    { x: 6.2, y: 0.48, z: -1.1, size: 0.96, rotY: 0.14 },
    { x: 7.3, y: 0.42, z: -1.25, size: 0.84, rotY: -0.08 },
    { x: 6.6, y: 1.32, z: -1.15, size: 0.72, rotY: 0.32 },
    { x: 18.8, y: 0.48, z: -1.15, size: 0.96, rotY: -0.12 },
    { x: 19.95, y: 0.44, z: -1.05, size: 0.88, rotY: 0.08 },
    { x: 23.4, y: 0.45, z: -1.2, size: 0.9, rotY: 0.22 },
    { x: 37.5, y: 0.48, z: -1.1, size: 0.96, rotY: -0.06 },
    { x: 38.6, y: 0.42, z: -1.25, size: 0.84, rotY: 0.18 },
    { x: 38.0, y: 1.3, z: -1.15, size: 0.72, rotY: -0.25 },
    { x: 53.5, y: 0.48, z: -1.15, size: 0.96, rotY: 0.1 },
    // West & east outer margins
    { x: -1.2, y: 0.48, z: 12.2, size: 0.96, rotY: 0.08 },
    { x: -1.15, y: 0.44, z: 13.35, size: 0.88, rotY: -0.15 },
    { x: -1.25, y: 0.48, z: 26.5, size: 0.96, rotY: 0.2 },
    { x: arena.widthTiles + 1.2, y: 0.48, z: 14.5, size: 0.96, rotY: -0.1 },
    { x: arena.widthTiles + 1.15, y: 0.44, z: 25.0, size: 0.88, rotY: 0.16 },
    // South outer apron
    { x: 19.2, y: 0.48, z: arena.heightTiles + 1.15, size: 0.96, rotY: 0.12 },
    { x: 20.3, y: 0.42, z: arena.heightTiles + 1.2, size: 0.84, rotY: -0.14 },
    { x: 39.2, y: 0.48, z: arena.heightTiles + 1.15, size: 0.96, rotY: -0.09 },
  ];

  const crateTex = resources.trackTexture(createCrateTexture(opts.anisotropy));
  const crateGeo = resources.trackGeometry(new THREE.BoxGeometry(1, 1, 1));
  const crateMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: crateTex,
      roughness: 0.92,
      metalness: 0.04,
    }),
  );
  const crateMesh = new THREE.InstancedMesh(crateGeo, crateMat, crateSpecs.length);
  crateMesh.castShadow = opts.shadowsEnabled;
  crateMesh.receiveShadow = opts.shadowsEnabled;

  for (let i = 0; i < crateSpecs.length; i += 1) {
    const c = crateSpecs[i];
    dummy.position.set(c.x, c.y, c.z);
    dummy.rotation.set(0, c.rotY, 0);
    dummy.scale.setScalar(c.size);
    dummy.updateMatrix();
    crateMesh.setMatrixAt(i, dummy.matrix);
  }
  crateMesh.instanceMatrix.needsUpdate = true;
  scene.add(crateMesh);

  // 3. Flush floor drain grates on the asphalt near doorways and along the belt
  const beltRect = worldRectToScene(arena.belt.pxRect, arena.tileSize);
  const gratePositions: Array<{ x: number; z: number }> = [
    { x: beltRect.x + 4.5, z: beltRect.z + beltRect.d + 1.25 },
    { x: beltRect.cx, z: beltRect.z + beltRect.d + 1.25 },
    { x: beltRect.x + beltRect.w - 4.5, z: beltRect.z + beltRect.d + 1.25 },
    { x: beltRect.x + 8.5, z: beltRect.z - 1.55 },
    { x: beltRect.x + beltRect.w - 8.5, z: beltRect.z - 1.55 },
  ];

  for (const base of arena.bases) {
    const door = worldRectToScene(base.door.pxRect, arena.tileSize);
    const outZ = base.side === "top" ? 1.55 : -1.55;
    gratePositions.push({ x: door.cx + 2.4, z: door.cz + outZ });
  }

  const grateTex = resources.trackTexture(createDrainGrateTexture(opts.anisotropy));
  const grateGeo = resources.trackGeometry(new THREE.PlaneGeometry(0.92, 0.56));
  grateGeo.rotateX(-Math.PI / 2);
  const grateMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: grateTex,
      roughness: 0.78,
      metalness: 0.28,
    }),
  );
  const grateMesh = new THREE.InstancedMesh(grateGeo, grateMat, gratePositions.length);
  grateMesh.receiveShadow = opts.shadowsEnabled;

  for (let i = 0; i < gratePositions.length; i += 1) {
    const g = gratePositions[i];
    dummy.position.set(g.x, 0.012, g.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    grateMesh.setMatrixAt(i, dummy.matrix);
  }
  grateMesh.instanceMatrix.needsUpdate = true;
  scene.add(grateMesh);
}
