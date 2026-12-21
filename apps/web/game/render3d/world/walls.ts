import * as THREE from "three";
import type { ArenaContract } from "../../render/types";
import { extractWallInstances } from "../math";
import { createWallBlockTexture } from "../textures";
import type { ResourceBag } from "./resources";

export const WALL_HEIGHT = 1.18;

/**
 * Builds every perimeter and lockup wall tile from `arena.wallBitmap` as a single
 * InstancedMesh (1 draw call). Neutral matte concrete cap + dark slate sides so
 * crew colours stay strictly inside bases.
 */
export function buildWalls(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: { readonly anisotropy: number; readonly shadowsEnabled: boolean },
): void {
  const wallInstances = extractWallInstances(arena);
  const boxGeo = resources.trackGeometry(new THREE.BoxGeometry(1, WALL_HEIGHT, 1));

  // Vertex colors give a matte concrete coping cap on +Y and darker depot walls on sides
  const posAttr = boxGeo.attributes.position;
  const normAttr = boxGeo.attributes.normal;
  const colors = new Float32Array(posAttr.count * 3);

  const capColor = new THREE.Color(0x7a7892);
  const sideTopColor = new THREE.Color(0x4a4864);
  const sideBottomColor = new THREE.Color(0x313049);

  for (let i = 0; i < posAttr.count; i += 1) {
    const ny = normAttr.getY(i);
    const py = posAttr.getY(i);
    const c = ny > 0.5 ? capColor : py > 0 ? sideTopColor : sideBottomColor;
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  boxGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const wallTex = resources.trackTexture(createWallBlockTexture(opts.anisotropy));

  const wallMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: wallTex,
      vertexColors: true,
      roughness: 0.93,
      metalness: 0.05,
    }),
  );

  const mesh = new THREE.InstancedMesh(boxGeo, wallMat, wallInstances.length);
  mesh.castShadow = opts.shadowsEnabled;
  mesh.receiveShadow = opts.shadowsEnabled;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < wallInstances.length; i += 1) {
    const tile = wallInstances[i];
    dummy.position.set(tile.x, WALL_HEIGHT / 2, tile.z);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();

  scene.add(mesh);
}
