import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { DOOR_LOCK_DURATION_MS, LOCK_COUNTDOWN_THRESHOLD_MS } from "shared";
import { BASE_PALETTE, DEPOT_COLORS, getBaseColorTheme } from "../../render/palette";
import type { ArenaContract, BaseRenderState } from "../../render/types";
import { worldPxToScene, worldRectToScene } from "../math";
import { createLockCountdownElement } from "../tags";
import {
  createBankKioskTexture,
  createBarrierTexture,
  createBaseFloorTexture,
  createHazardStripeTexture,
} from "../textures";
import type { ResourceBag } from "./resources";

export interface BasesHandle {
  setBases(bases: readonly BaseRenderState[]): void;
  update(elapsedMs: number): void;
  dispose(): void;
}

/**
 * Builds the 6 crew lockups strictly from `arena.bases`:
 * - crew-coloured interior floors and tightly contained interior crew lights
 * - doorway orange/ink hazard thresholds
 * - BANK kiosks (instanced body, face, crew trim)
 * - stepped matte circular pedestals with crew rims (instanced)
 * - optional locked rival door security barrier + countdown badge
 */
export function buildBases(
  scene: THREE.Scene,
  arena: ArenaContract,
  resources: ResourceBag,
  opts: {
    readonly anisotropy: number;
    readonly shadowsEnabled: boolean;
    readonly lockedBaseIndex: number | null;
  },
): BasesHandle {
  const baseCount = arena.bases.length;
  const totalPedestals = arena.bases.reduce(
    (sum, base) => sum + base.pedestals.length,
    0,
  );

  // 1. Interior crew-coloured lockup floors + tightly contained interior lights
  const interiorGeo = resources.trackGeometry(new THREE.PlaneGeometry(1, 1));
  interiorGeo.rotateX(-Math.PI / 2);

  for (const base of arena.bases) {
    const theme = getBaseColorTheme(base.index);
    const interiorRect = worldRectToScene(base.interiorPxRect, arena.tileSize);
    const floorTex = resources.trackTexture(createBaseFloorTexture(theme, opts.anisotropy));

    const floorMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: 0.9,
        metalness: 0.04,
      }),
    );

    const floorMesh = new THREE.Mesh(interiorGeo, floorMat);
    floorMesh.scale.set(interiorRect.w, 1, interiorRect.d);
    floorMesh.position.set(interiorRect.cx, 0.015, interiorRect.cz);
    floorMesh.receiveShadow = opts.shadowsEnabled;
    scene.add(floorMesh);

    // Soft crew point light strictly contained inside the 6x4 lockup walls so
    // crew hues illuminate the interior without tinting the outer asphalt yard.
    const light = new THREE.PointLight(theme.fill, 8.5, 5.8, 1.9);
    light.position.set(interiorRect.cx, 1.55, interiorRect.cz);
    scene.add(light);
  }

  // 2. Doorway orange/ink hazard stripe threshold plates (1 InstancedMesh)
  const hazardTex = resources.trackTexture(createHazardStripeTexture(opts.anisotropy));
  const hazardGeo = resources.trackGeometry(new THREE.PlaneGeometry(1, 1));
  hazardGeo.rotateX(-Math.PI / 2);
  const hazardMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.9,
      metalness: 0.04,
    }),
  );
  const hazardMesh = new THREE.InstancedMesh(hazardGeo, hazardMat, baseCount);
  hazardMesh.receiveShadow = opts.shadowsEnabled;

  // 3. BANK kiosks (3 InstancedMeshes: body, crew top trim, BANK front console)
  const kioskBodyGeo = resources.trackGeometry(new THREE.BoxGeometry(0.96, 0.84, 0.48));
  const kioskTrimGeo = resources.trackGeometry(new THREE.BoxGeometry(1.02, 0.09, 0.54));
  const kioskFaceGeo = resources.trackGeometry(new THREE.PlaneGeometry(0.84, 0.68));
  const kioskFaceTex = resources.trackTexture(createBankKioskTexture(opts.anisotropy));

  const kioskBodyMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x2b2944,
      roughness: 0.88,
      metalness: 0.14,
    }),
  );
  const kioskTrimMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.8,
      metalness: 0.08,
    }),
  );
  const kioskFaceMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      map: kioskFaceTex,
      roughness: 0.72,
      metalness: 0.1,
      emissive: 0x3b3860,
      emissiveIntensity: 0.25,
    }),
  );

  const kioskBodyMesh = new THREE.InstancedMesh(kioskBodyGeo, kioskBodyMat, baseCount);
  const kioskTrimMesh = new THREE.InstancedMesh(kioskTrimGeo, kioskTrimMat, baseCount);
  const kioskFaceMesh = new THREE.InstancedMesh(kioskFaceGeo, kioskFaceMat, baseCount);
  kioskBodyMesh.castShadow = opts.shadowsEnabled;
  kioskBodyMesh.receiveShadow = opts.shadowsEnabled;

  // 4. Stepped matte pedestals (2 InstancedMeshes for all 36 pedestals)
  const pedBodyGeo = resources.trackGeometry(new THREE.CylinderGeometry(0.35, 0.44, 0.24, 16));
  const pedRimGeo = resources.trackGeometry(new THREE.TorusGeometry(0.36, 0.042, 8, 20));
  pedRimGeo.rotateX(Math.PI / 2);

  const pedBodyMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0x232238,
      roughness: 0.88,
      metalness: 0.12,
    }),
  );
  const pedRimMat = resources.trackMaterial(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.76,
      metalness: 0.1,
    }),
  );

  const pedBodyMesh = new THREE.InstancedMesh(pedBodyGeo, pedBodyMat, totalPedestals);
  const pedRimMesh = new THREE.InstancedMesh(pedRimGeo, pedRimMat, totalPedestals);
  pedBodyMesh.castShadow = opts.shadowsEnabled;
  pedBodyMesh.receiveShadow = opts.shadowsEnabled;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let pedIdx = 0;

  for (let b = 0; b < baseCount; b += 1) {
    const base = arena.bases[b];
    const theme = BASE_PALETTE[base.index % BASE_PALETTE.length];

    // Hazard doorway threshold extending slightly out onto the apron
    const doorRect = worldRectToScene(base.door.pxRect, arena.tileSize);
    const outZ = base.side === "top" ? 0.2 : -0.2;
    dummy.position.set(doorRect.cx, 0.02, doorRect.cz + outZ);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(doorRect.w + 0.16, 1, doorRect.d + 0.4);
    dummy.updateMatrix();
    hazardMesh.setMatrixAt(b, dummy.matrix);

    // BANK kiosk against back interior wall
    const kioskPos = worldPxToScene(base.kiosk, 0, arena.tileSize);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.position.set(kioskPos.x, 0.42, kioskPos.z);
    dummy.updateMatrix();
    kioskBodyMesh.setMatrixAt(b, dummy.matrix);

    dummy.position.set(kioskPos.x, 0.86, kioskPos.z);
    dummy.updateMatrix();
    kioskTrimMesh.setMatrixAt(b, dummy.matrix);
    color.setHex(theme.fill);
    kioskTrimMesh.setColorAt(b, color);

    const faceZOffset = base.side === "top" ? 0.245 : -0.245;
    dummy.position.set(kioskPos.x, 0.44, kioskPos.z + faceZOffset);
    dummy.rotation.set(0, base.side === "top" ? 0 : Math.PI, 0);
    dummy.updateMatrix();
    kioskFaceMesh.setMatrixAt(b, dummy.matrix);

    // 6 pedestals
    color.setHex(theme.rim);
    dummy.rotation.set(0, 0, 0);
    for (const ped of base.pedestals) {
      const p = worldPxToScene(ped.px, 0, arena.tileSize);
      dummy.position.set(p.x, 0.12, p.z);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pedBodyMesh.setMatrixAt(pedIdx, dummy.matrix);

      dummy.position.set(p.x, 0.24, p.z);
      dummy.updateMatrix();
      pedRimMesh.setMatrixAt(pedIdx, dummy.matrix);
      pedRimMesh.setColorAt(pedIdx, color);
      pedIdx += 1;
    }
  }

  hazardMesh.instanceMatrix.needsUpdate = true;
  kioskBodyMesh.instanceMatrix.needsUpdate = true;
  kioskTrimMesh.instanceMatrix.needsUpdate = true;
  if (kioskTrimMesh.instanceColor) kioskTrimMesh.instanceColor.needsUpdate = true;
  kioskFaceMesh.instanceMatrix.needsUpdate = true;
  pedBodyMesh.instanceMatrix.needsUpdate = true;
  pedRimMesh.instanceMatrix.needsUpdate = true;
  if (pedRimMesh.instanceColor) pedRimMesh.instanceColor.needsUpdate = true;

  scene.add(
    hazardMesh,
    kioskBodyMesh,
    kioskTrimMesh,
    kioskFaceMesh,
    pedBodyMesh,
    pedRimMesh,
  );

  // 5. Doorway security barriers + countdown badges (demo lock in diorama mode, dynamic via setBases in live mode)
  interface LockVisualEntry {
    readonly barrierMesh: THREE.Mesh;
    readonly barrierMat: THREE.MeshBasicMaterial;
    readonly badgeHandle: {
      element: HTMLDivElement;
      update: (remainingMs: number, urgent: boolean) => void;
    };
    readonly badgeObj: CSS2DObject;
    remainingMs: number;
    visible: boolean;
  }

  let sharedBarrierTex: THREE.Texture | null = null;
  const lockVisuals = new Map<number, LockVisualEntry>();
  let useLiveLocks = false;

  const ensureLockVisual = (baseIndex: number): LockVisualEntry | null => {
    const existing = lockVisuals.get(baseIndex);
    if (existing) return existing;

    const base = arena.bases.find((candidate) => candidate.index === baseIndex);
    if (!base) return null;

    if (!sharedBarrierTex) {
      sharedBarrierTex = resources.trackTexture(createBarrierTexture());
    }

    const doorRect = worldRectToScene(base.door.pxRect, arena.tileSize);
    const barrierGeo = resources.trackGeometry(
      new THREE.BoxGeometry(doorRect.w - 0.08, 1.18, 0.12),
    );
    const barrierMat = resources.trackMaterial(
      new THREE.MeshBasicMaterial({
        map: sharedBarrierTex,
        color: DEPOT_COLORS.alarm,
        transparent: true,
        opacity: 0.62,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );

    const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
    barrierMesh.position.set(doorRect.cx, 0.59, doorRect.cz);
    scene.add(barrierMesh);

    const badgeHandle = createLockCountdownElement(DOOR_LOCK_DURATION_MS / 1000);
    const badgeObj = new CSS2DObject(badgeHandle.element);
    badgeObj.position.set(doorRect.cx, 1.52, doorRect.cz);
    scene.add(badgeObj);

    const entry: LockVisualEntry = {
      barrierMesh,
      barrierMat,
      badgeHandle,
      badgeObj,
      remainingMs: 0,
      visible: true,
    };
    lockVisuals.set(baseIndex, entry);
    return entry;
  };

  const applyLockAppearance = (
    entry: LockVisualEntry,
    remainingMs: number,
    elapsedMs: number,
  ): void => {
    const urgent = remainingMs <= LOCK_COUNTDOWN_THRESHOLD_MS;
    entry.badgeHandle.update(remainingMs, urgent);
    const pulse = 0.54 + Math.sin((elapsedMs / 1000) * (urgent ? 7.5 : 3.0)) * 0.12;
    entry.barrierMat.opacity = pulse;
    entry.barrierMat.color.setHex(
      urgent ? DEPOT_COLORS.alarm : DEPOT_COLORS.sodium,
    );
  };

  const demoLockedBaseIndex = opts.lockedBaseIndex;
  if (demoLockedBaseIndex !== null) {
    ensureLockVisual(demoLockedBaseIndex);
  }

  return {
    setBases(bases: readonly BaseRenderState[]) {
      useLiveLocks = true;
      const incoming = new Map<number, BaseRenderState>();
      for (const state of bases) {
        incoming.set(state.baseIndex, state);
      }

      for (const base of arena.bases) {
        const state = incoming.get(base.index);
        const remainingMs =
          state && state.active !== false ? Math.max(0, state.lockRemainingMs ?? 0) : 0;

        if (remainingMs > 0) {
          const entry = ensureLockVisual(base.index);
          if (!entry) continue;
          entry.remainingMs = remainingMs;
          entry.visible = true;
          entry.barrierMesh.visible = true;
          entry.badgeObj.visible = true;
          entry.badgeHandle.element.style.display = "";
          applyLockAppearance(entry, remainingMs, 0);
        } else {
          const existing = lockVisuals.get(base.index);
          if (existing) {
            existing.remainingMs = 0;
            existing.visible = false;
            existing.barrierMesh.visible = false;
            existing.badgeObj.visible = false;
            existing.badgeHandle.element.style.display = "none";
          }
        }
      }
    },
    update(elapsedMs: number) {
      if (!useLiveLocks) {
        if (demoLockedBaseIndex === null) return;
        const demoEntry = lockVisuals.get(demoLockedBaseIndex);
        if (!demoEntry) return;
        // Loop a 30s lock countdown starting at 24s remaining so the demo stays live
        const cycleElapsed = (elapsedMs + 6000) % DOOR_LOCK_DURATION_MS;
        const remainingMs = DOOR_LOCK_DURATION_MS - cycleElapsed;
        applyLockAppearance(demoEntry, remainingMs, elapsedMs);
        return;
      }

      for (const entry of lockVisuals.values()) {
        if (!entry.visible || entry.remainingMs <= 0) continue;
        applyLockAppearance(entry, entry.remainingMs, elapsedMs);
      }
    },
    dispose() {
      for (const entry of lockVisuals.values()) {
        entry.badgeObj.element.remove();
        entry.badgeObj.removeFromParent();
        entry.barrierMesh.removeFromParent();
      }
      lockVisuals.clear();
      sharedBarrierTex = null;
    },
  };
}
