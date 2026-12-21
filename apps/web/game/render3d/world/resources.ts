import type * as THREE from "three";

/**
 * Tracks GPU resources created by world builders so unmount disposes every
 * geometry, material, and texture deterministically.
 */
export class ResourceBag {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  public trackGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.push(geometry);
    return geometry;
  }

  public trackMaterial<T extends THREE.Material>(material: T): T {
    this.materials.push(material);
    return material;
  }

  public trackTexture<T extends THREE.Texture>(texture: T): T {
    this.textures.push(texture);
    return texture;
  }

  public disposeAll(): void {
    for (const geometry of this.geometries) {
      geometry.dispose();
    }
    this.geometries.length = 0;

    for (const material of this.materials) {
      material.dispose();
    }
    this.materials.length = 0;

    for (const texture of this.textures) {
      texture.dispose();
    }
    this.textures.length = 0;
  }
}
