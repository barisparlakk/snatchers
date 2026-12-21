import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { DEPOT_COLORS, getBaseColorTheme } from "../../render/palette";
import type { ArenaContract, PlayerRenderState } from "../../render/types";
import { worldPxToScene } from "../math";
import { createPlayerNamePillElement } from "../tags";
import { createGroundShadowTexture } from "../textures";
import type { ResourceBag } from "./resources";

const MAX_PLAYERS = 6;
const OUTLINE_COLOR = 0x100f20;

interface PlayerAnimState {
  readonly id: string;
  readonly baseIndex: number;
  readonly isLocal: boolean;
  readonly label: CSS2DObject;
  x: number;
  z: number;
  facingAngle: number;
  walkPhase: number;
  leanAngle: number;
  carryBlend: number;
  idlePhase: number;
}

/**
 * Merges multiple BufferGeometries (position + normal) into one non-indexed geometry
 * so static character parts (torso + head, or both eyes) render in a single draw call.
 */
function mergeSimpleGeometries(geometries: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = geometries.map((g) => (g.index ? g.toNonIndexed() : g.clone()));
  let totalVerts = 0;
  for (const g of nonIndexed) {
    totalVerts += g.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (const g of nonIndexed) {
    const pos = g.attributes.position;
    let norm = g.attributes.normal;
    if (!norm) {
      g.computeVertexNormals();
      norm = g.attributes.normal;
    }
    for (let i = 0; i < pos.count; i += 1) {
      const dst = (offset + i) * 3;
      positions[dst] = pos.getX(i);
      positions[dst + 1] = pos.getY(i);
      positions[dst + 2] = pos.getZ(i);
      normals[dst] = norm.getX(i);
      normals[dst + 1] = norm.getY(i);
      normals[dst + 2] = norm.getZ(i);
    }
    offset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds an inflated back-face hull geometry for stylized cartoon/diorama ink outlines.
 */
function createOutlineGeometry(source: THREE.BufferGeometry, inflate: number): THREE.BufferGeometry {
  const clone = source.index ? source.toNonIndexed() : source.clone();
  if (!clone.attributes.normal) {
    clone.computeVertexNormals();
  }
  const pos = clone.attributes.position;
  const norm = clone.attributes.normal;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setXYZ(
      i,
      pos.getX(i) + norm.getX(i) * inflate,
      pos.getY(i) + norm.getY(i) * inflate,
      pos.getZ(i) + norm.getZ(i) * inflate,
    );
  }
  pos.needsUpdate = true;
  clone.computeBoundingSphere();
  return clone;
}

/**
 * Renders readable low-poly stylized characters (~1.12 tiles tall) built from primitives:
 * - rounded capsule torso + spherical head in crew colour
 * - articulated shoulder-pivoted arms and hip-pivoted legs
 * - dark visor & light eyes showing facing direction
 * - dark ink outline via back-face hull on every limb and body
 * - walk bob/lean/stride + idle breathing (respects prefers-reduced-motion)
 * - thin white ground ring for local player
 * - carrying pose (arms raised up + warm carry halo) when `carrying` is set
 *
 * Uses shared InstancedMeshes so all 4-6 players cost ~11 draw calls total.
 */
export class Player3DManager {
  private readonly scene: THREE.Scene;
  private readonly arena: ArenaContract;
  private readonly states = new Map<string, PlayerAnimState>();
  private reducedMotion = false;

  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly bodyOutlineMesh: THREE.InstancedMesh;
  private readonly visorMesh: THREE.InstancedMesh;
  private readonly eyesMesh: THREE.InstancedMesh;
  private readonly armsMesh: THREE.InstancedMesh;
  private readonly armsOutlineMesh: THREE.InstancedMesh;
  private readonly legsMesh: THREE.InstancedMesh;
  private readonly legsOutlineMesh: THREE.InstancedMesh;
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly localRingMesh: THREE.Mesh;
  private readonly carryHaloMesh: THREE.Mesh;

  private readonly bodyDummy = new THREE.Object3D();
  private readonly partDummy = new THREE.Object3D();
  private readonly parentMat = new THREE.Matrix4();
  private readonly localMat = new THREE.Matrix4();
  private readonly finalMat = new THREE.Matrix4();
  private readonly colorTmp = new THREE.Color();
  private readonly colorTmp2 = new THREE.Color();

  constructor(
    scene: THREE.Scene,
    arena: ArenaContract,
    resources: ResourceBag,
    opts: { readonly shadowsEnabled: boolean; readonly reducedMotion: boolean },
  ) {
    this.scene = scene;
    this.arena = arena;
    this.reducedMotion = opts.reducedMotion;

    // 1. Merged capsule torso + rounded head (~1.16 tiles total height from ground y=0)
    const torso = new THREE.CapsuleGeometry(0.24, 0.25, 6, 12);
    torso.translate(0, 0.52, 0);
    const head = new THREE.SphereGeometry(0.245, 14, 12);
    head.scale(1.0, 0.96, 0.98);
    head.translate(0, 0.94, 0);
    const bodyGeo = resources.trackGeometry(mergeSimpleGeometries([torso, head]));
    torso.dispose();
    head.dispose();

    const bodyOutlineGeo = resources.trackGeometry(createOutlineGeometry(bodyGeo, 0.036));

    // 2. Visor band + twin eyes on the front (+Z) of the head
    const visorGeo = resources.trackGeometry(new THREE.BoxGeometry(0.3, 0.12, 0.11));
    visorGeo.translate(0, 0.94, 0.2);

    const eyeL = new THREE.SphereGeometry(0.034, 8, 6);
    eyeL.translate(-0.07, 0.945, 0.26);
    const eyeR = new THREE.SphereGeometry(0.034, 8, 6);
    eyeR.translate(0.07, 0.945, 0.26);
    const eyesGeo = resources.trackGeometry(mergeSimpleGeometries([eyeL, eyeR]));
    eyeL.dispose();
    eyeR.dispose();

    // 3. Arm geometry pivoted at shoulder (0, 0, 0) extending downward along -Y
    const armGeo = resources.trackGeometry(new THREE.CapsuleGeometry(0.075, 0.19, 5, 10));
    armGeo.translate(0, -0.15, 0);
    const armOutlineGeo = resources.trackGeometry(createOutlineGeometry(armGeo, 0.028));

    // 4. Leg geometry pivoted at hip (0, 0, 0) extending downward along -Y
    const legGeo = resources.trackGeometry(new THREE.CapsuleGeometry(0.085, 0.14, 5, 10));
    legGeo.translate(0, -0.15, 0);
    const legOutlineGeo = resources.trackGeometry(createOutlineGeometry(legGeo, 0.028));

    // 5. Contact shadow, local white ground ring, carrying overhead halo
    const shadowTex = resources.trackTexture(createGroundShadowTexture());
    const shadowGeo = resources.trackGeometry(new THREE.PlaneGeometry(0.96, 0.96));
    shadowGeo.rotateX(-Math.PI / 2);

    const localRingGeo = resources.trackGeometry(new THREE.RingGeometry(0.42, 0.48, 32));
    localRingGeo.rotateX(-Math.PI / 2);

    const carryHaloGeo = resources.trackGeometry(new THREE.TorusGeometry(0.28, 0.035, 8, 24));
    carryHaloGeo.rotateX(Math.PI / 2);

    // Materials — slightly lifted crew roughness & matte bounce so silhouettes stay crisp at night
    const crewBodyMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.68,
        metalness: 0.04,
      }),
    );
    const legMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0.05,
      }),
    );
    const outlineMat = resources.trackMaterial(
      new THREE.MeshBasicMaterial({
        color: OUTLINE_COLOR,
        side: THREE.BackSide,
      }),
    );
    const visorMat = resources.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: DEPOT_COLORS.ink,
        roughness: 0.55,
        metalness: 0.18,
      }),
    );
    const eyesMat = resources.trackMaterial(
      new THREE.MeshBasicMaterial({
        color: DEPOT_COLORS.chalk,
      }),
    );
    const shadowMat = resources.trackMaterial(
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
      }),
    );
    const localRingMat = resources.trackMaterial(
      new THREE.MeshBasicMaterial({
        color: DEPOT_COLORS.chalk,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    );
    const carryHaloMat = resources.trackMaterial(
      new THREE.MeshBasicMaterial({
        color: DEPOT_COLORS.sodium,
        transparent: true,
        opacity: 0.85,
      }),
    );

    // InstancedMeshes (all frustumCulled = false because instance positions update every frame)
    this.bodyMesh = new THREE.InstancedMesh(bodyGeo, crewBodyMat, MAX_PLAYERS);
    this.bodyMesh.castShadow = opts.shadowsEnabled;
    this.bodyMesh.receiveShadow = opts.shadowsEnabled;
    this.bodyMesh.frustumCulled = false;

    this.bodyOutlineMesh = new THREE.InstancedMesh(bodyOutlineGeo, outlineMat, MAX_PLAYERS);
    this.bodyOutlineMesh.frustumCulled = false;

    this.visorMesh = new THREE.InstancedMesh(visorGeo, visorMat, MAX_PLAYERS);
    this.visorMesh.frustumCulled = false;

    this.eyesMesh = new THREE.InstancedMesh(eyesGeo, eyesMat, MAX_PLAYERS);
    this.eyesMesh.frustumCulled = false;

    this.armsMesh = new THREE.InstancedMesh(armGeo, crewBodyMat, MAX_PLAYERS * 2);
    this.armsMesh.frustumCulled = false;

    this.armsOutlineMesh = new THREE.InstancedMesh(armOutlineGeo, outlineMat, MAX_PLAYERS * 2);
    this.armsOutlineMesh.frustumCulled = false;

    this.legsMesh = new THREE.InstancedMesh(legGeo, legMat, MAX_PLAYERS * 2);
    this.legsMesh.frustumCulled = false;

    this.legsOutlineMesh = new THREE.InstancedMesh(legOutlineGeo, outlineMat, MAX_PLAYERS * 2);
    this.legsOutlineMesh.frustumCulled = false;

    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, MAX_PLAYERS);
    this.shadowMesh.frustumCulled = false;

    this.localRingMesh = new THREE.Mesh(localRingGeo, localRingMat);
    this.localRingMesh.position.y = 0.032;
    this.localRingMesh.visible = false;

    this.carryHaloMesh = new THREE.Mesh(carryHaloGeo, carryHaloMat);
    this.carryHaloMesh.visible = false;

    scene.add(
      this.bodyMesh,
      this.bodyOutlineMesh,
      this.visorMesh,
      this.eyesMesh,
      this.armsMesh,
      this.armsOutlineMesh,
      this.legsMesh,
      this.legsOutlineMesh,
      this.shadowMesh,
      this.localRingMesh,
      this.carryHaloMesh,
    );
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  public sync(players: readonly PlayerRenderState[], deltaMs: number, elapsedMs: number): void {
    const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));
    const elapsedSec = elapsedMs / 1000;
    const count = Math.min(players.length, MAX_PLAYERS);

    const activeIds = new Set<string>();
    let hasLocal = false;
    let hasCarrying = false;

    for (let i = 0; i < count; i += 1) {
      const p = players[i];
      activeIds.add(p.id);
      const theme = getBaseColorTheme(p.baseIndex);
      const isLocal = p.isLocal === true;
      const isCarrying = p.carrying === true;

      const scenePos = worldPxToScene({ x: p.x, y: p.y }, 0, this.arena.tileSize);
      let state = this.states.get(p.id);

      if (!state) {
        const labelEl = createPlayerNamePillElement(p.name, theme.rimHex, isLocal);
        const label = new CSS2DObject(labelEl);
        this.scene.add(label);

        state = {
          id: p.id,
          baseIndex: p.baseIndex,
          isLocal,
          label,
          x: scenePos.x,
          z: scenePos.z,
          facingAngle: Math.atan2(p.facingX ?? 0, p.facingY ?? 1),
          walkPhase: p.baseIndex * 1.3,
          leanAngle: 0,
          carryBlend: isCarrying ? 1 : 0,
          idlePhase: p.baseIndex * 0.9,
        };
        this.states.set(p.id, state);
      }

      const distMoved = Math.hypot(scenePos.x - state.x, scenePos.z - state.z);
      const moving = distMoved > 0.002;
      state.x = scenePos.x;
      state.z = scenePos.z;

      // Facing rotation
      const fx = p.facingX ?? 0;
      const fy = p.facingY ?? 1;
      if (Math.hypot(fx, fy) > 0.01) {
        state.facingAngle = Math.atan2(fx, fy);
      }

      // Walk phase, forward lean, carry arm raise blend
      const blendRate = this.reducedMotion ? 1 : 1 - Math.exp(-12 * dtSec);
      const targetLean = !this.reducedMotion && moving ? 0.14 : 0;
      state.leanAngle += (targetLean - state.leanAngle) * blendRate;

      const targetCarry = isCarrying ? 1 : 0;
      state.carryBlend += (targetCarry - state.carryBlend) * blendRate;

      let walkBob = 0;
      let strideSin = 0;
      if (!this.reducedMotion && moving) {
        state.walkPhase += dtSec * 12.5;
        walkBob = Math.abs(Math.sin(state.walkPhase)) * 0.075;
        strideSin = Math.sin(state.walkPhase);
      } else if (!this.reducedMotion) {
        // Settle stride smoothly back toward neutral
        strideSin = 0;
      }

      // Idle breathing squash/stretch (skipped under prefers-reduced-motion)
      const breathe = !this.reducedMotion && !moving
        ? Math.sin(elapsedSec * 2.4 + state.idlePhase) * 0.025
        : 0;
      const scaleY = 1 + breathe;
      const scaleXZ = 1 - breathe * 0.45;

      // Root body transform (torso + head + visor + eyes)
      this.bodyDummy.position.set(state.x, walkBob, state.z);
      this.bodyDummy.rotation.set(0, state.facingAngle, 0);
      this.bodyDummy.rotateX(state.leanAngle);
      this.bodyDummy.scale.set(scaleXZ, scaleY, scaleXZ);
      this.bodyDummy.updateMatrix();
      this.parentMat.copy(this.bodyDummy.matrix);

      this.bodyMesh.setMatrixAt(i, this.parentMat);
      this.bodyOutlineMesh.setMatrixAt(i, this.parentMat);
      this.visorMesh.setMatrixAt(i, this.parentMat);
      this.eyesMesh.setMatrixAt(i, this.parentMat);

      // Brighten crew colour slightly toward rimHex so characters read clearly against night asphalt
      this.colorTmp.setHex(theme.fill);
      this.colorTmp2.setHex(theme.rim);
      this.colorTmp.lerp(this.colorTmp2, 0.16);
      this.bodyMesh.setColorAt(i, this.colorTmp);

      // Articulated left & right arms (swing while walking, raise overhead when carrying)
      const armBaseIdx = i * 2;
      for (let side = 0; side < 2; side += 1) {
        const sign = side === 0 ? -1 : 1;
        const swingX = strideSin * 0.55 * sign;
        const carryX = -2.75; // arms straight up overhead
        const armRotX = swingX * (1 - state.carryBlend) + carryX * state.carryBlend;
        const armRotZ = sign * (0.24 * (1 - state.carryBlend) - 0.2 * state.carryBlend);

        this.partDummy.position.set(sign * 0.3, 0.67, 0);
        this.partDummy.rotation.set(armRotX, 0, armRotZ);
        this.partDummy.scale.set(1, 1, 1);
        this.partDummy.updateMatrix();
        this.localMat.copy(this.partDummy.matrix);
        this.finalMat.multiplyMatrices(this.parentMat, this.localMat);

        this.armsMesh.setMatrixAt(armBaseIdx + side, this.finalMat);
        this.armsOutlineMesh.setMatrixAt(armBaseIdx + side, this.finalMat);
        this.armsMesh.setColorAt(armBaseIdx + side, this.colorTmp);
      }

      // Articulated left & right legs (stride opposite to arms, anchored cleanly on ground)
      this.colorTmp.setHex(theme.deep);
      this.colorTmp2.setHex(theme.fill);
      const legColor = this.colorTmp.lerp(this.colorTmp2, 0.55);
      for (let side = 0; side < 2; side += 1) {
        const sign = side === 0 ? -1 : 1;
        const legRotX = -strideSin * 0.62 * sign;

        this.partDummy.position.set(sign * 0.12, 0.3, 0);
        this.partDummy.rotation.set(legRotX, 0, 0);
        this.partDummy.scale.set(1, 1, 1);
        this.partDummy.updateMatrix();
        this.localMat.copy(this.partDummy.matrix);
        this.finalMat.multiplyMatrices(this.parentMat, this.localMat);

        this.legsMesh.setMatrixAt(armBaseIdx + side, this.finalMat);
        this.legsOutlineMesh.setMatrixAt(armBaseIdx + side, this.finalMat);
        this.legsMesh.setColorAt(armBaseIdx + side, legColor);
      }

      // Ground contact shadow
      this.partDummy.position.set(state.x, 0.022, state.z);
      this.partDummy.rotation.set(0, 0, 0);
      this.partDummy.scale.set(1, 1, 1);
      this.partDummy.updateMatrix();
      this.shadowMesh.setMatrixAt(i, this.partDummy.matrix);

      // Local player ground ring & carrying halo
      if (isLocal) {
        hasLocal = true;
        this.localRingMesh.position.set(state.x, 0.032, state.z);
        this.localRingMesh.visible = true;

        if (isCarrying) {
          hasCarrying = true;
          const haloBob = this.reducedMotion ? 0 : Math.sin(elapsedSec * 4.2) * 0.04;
          this.carryHaloMesh.position.set(state.x, 1.28 + walkBob + haloBob, state.z);
          this.carryHaloMesh.visible = true;
        }
      }

      // Floating name pill above head (higher when carrying)
      const pillY = isCarrying ? 1.66 : 1.38;
      state.label.position.set(state.x, pillY + walkBob, state.z);
    }

    // Remove labels for players no longer present
    for (const [id, st] of this.states.entries()) {
      if (!activeIds.has(id)) {
        st.label.element.remove();
        st.label.removeFromParent();
        this.states.delete(id);
      }
    }

    this.localRingMesh.visible = hasLocal;
    this.carryHaloMesh.visible = hasCarrying;

    this.bodyMesh.count = count;
    this.bodyOutlineMesh.count = count;
    this.visorMesh.count = count;
    this.eyesMesh.count = count;
    this.armsMesh.count = count * 2;
    this.armsOutlineMesh.count = count * 2;
    this.legsMesh.count = count * 2;
    this.legsOutlineMesh.count = count * 2;
    this.shadowMesh.count = count;

    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.bodyOutlineMesh.instanceMatrix.needsUpdate = true;
    this.visorMesh.instanceMatrix.needsUpdate = true;
    this.eyesMesh.instanceMatrix.needsUpdate = true;
    this.armsMesh.instanceMatrix.needsUpdate = true;
    this.armsOutlineMesh.instanceMatrix.needsUpdate = true;
    this.legsMesh.instanceMatrix.needsUpdate = true;
    this.legsOutlineMesh.instanceMatrix.needsUpdate = true;
    this.shadowMesh.instanceMatrix.needsUpdate = true;

    if (this.bodyMesh.instanceColor) this.bodyMesh.instanceColor.needsUpdate = true;
    if (this.armsMesh.instanceColor) this.armsMesh.instanceColor.needsUpdate = true;
    if (this.legsMesh.instanceColor) this.legsMesh.instanceColor.needsUpdate = true;
  }

  public dispose(): void {
    for (const state of this.states.values()) {
      state.label.element.remove();
      state.label.removeFromParent();
    }
    this.states.clear();
  }
}
