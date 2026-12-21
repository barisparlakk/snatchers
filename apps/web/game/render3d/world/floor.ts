import * as THREE from "three";
import { DEPOT_COLORS } from "../../render/palette";
import type { ArenaContract } from "../../render/types";
import { createAsphaltRoughnessTexture, createYardFloorTexture } from "../textures";
import type { ResourceBag } from "./resources";

/**
 * Builds the outer night-ink apron and the matte asphalt freight-yard floor
 * with faint painted yard lines and parking-bay markings.
 */
export function buildFloor(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: { readonly anisotropy: number; readonly highQuality: boolean },
): void {
  // Deep ink outer apron extending beyond the 60x40 yard walls
  const apronGeo = resources.trackGeometry(new THREE.PlaneGeometry(180, 150));
  apronGeo.rotateX(-Math.PI / 2);
  const apronMat = resources.trackMaterial(
    new THREE.MeshBasicMaterial({ color: DEPOT_COLORS.ink }),
  );
  const apron = new THREE.Mesh(apronGeo, apronMat);
  apron.position.set(arena.widthTiles / 2, -0.025, arena.heightTiles / 2);
  scene.add(apron);

  // Main matte asphalt depot floor
  const floorTex = resources.trackTexture(createYardFloorTexture(arena, opts.anisotropy));
  const roughnessTex = opts.highQuality
    ? resources.trackTexture(createAsphaltRoughnessTexture(opts.anisotropy))
    : undefined;

  const floorGeo = resources.trackGeometry(
    new THREE.PlaneGeometry(arena.widthTiles, arena.heightTiles),
  );
  floorGeo.rotateX(-Math.PI / 2);

  const floorMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: floorTex,
      roughnessMap: roughnessTex,
      roughness: opts.highQuality ? 0.96 : 0.92,
      metalness: 0.03,
    }),
  );

  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.set(arena.widthTiles / 2, 0, arena.heightTiles / 2);
  floor.receiveShadow = opts.highQuality;
  scene.add(floor);
}
