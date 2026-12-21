import {
  BASE_SPEED_PX_PER_SEC,
  CARRYING_SPEED_PX_PER_SEC,
} from "shared";
import { ARENA_CONTRACT, isWallPx } from "./arenaData";
import type { ArenaBase, ArenaContract, ArenaPx, PlayerRenderState } from "./types";

const MOCK_NAMES = ["Vex", "Kora", "Milo", "Sable", "Riko", "Nyx"] as const;

interface MockAgent {
  readonly id: string;
  readonly name: string;
  readonly baseIndex: number;
  x: number;
  y: number;
  facingX: number;
  facingY: number;
  readonly waypoints: readonly ArenaPx[];
  waypointIndex: number;
  carrying: boolean;
}

/**
 * Returns true ONLY when the explicit ?mock=1 query parameter is present.
 * Without ?mock=1, mock players are never created.
 */
export function isMockModeEnabled(search?: string): boolean {
  const query =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  if (!query) return false;
  const params = new URLSearchParams(query);
  return params.get("mock") === "1";
}

function buildPatrolWaypoints(base: ArenaBase, arena: ArenaContract): ArenaPx[] {
  const doorCenterX = base.door.pxRect.x + base.door.pxRect.w / 2;
  const doorCenterY = base.door.pxRect.y + base.door.pxRect.h / 2;
  const outsideOffset = base.door.inwardNormal.y === -1 ? 64 : -64;
  const outsideDoor: ArenaPx = {
    x: doorCenterX,
    y: doorCenterY + outsideOffset,
  };

  // Patrol out of own base, down to the conveyor belt lane, across the plaza, and back home
  const beltLaneY =
    base.side === "top"
      ? arena.belt.pxRect.y - 44
      : arena.belt.pxRect.y + arena.belt.pxRect.h + 44;

  const leftPlazaX = arena.plaza.pxRect.x + 120 + (base.index % 3) * 90;
  const rightPlazaX = arena.plaza.pxRect.x + arena.plaza.pxRect.w - 120 - ((2 - (base.index % 3)) * 90);

  const raidTargetBase = arena.bases[(base.index + 3) % arena.bases.length];
  const raidDoorX = raidTargetBase.door.pxRect.x + raidTargetBase.door.pxRect.w / 2;
  const raidOutsideY =
    raidTargetBase.door.pxRect.y +
    raidTargetBase.door.pxRect.h / 2 +
    (raidTargetBase.door.inwardNormal.y === -1 ? 56 : -56);

  return [
    { x: base.spawn.x, y: base.spawn.y },
    { x: doorCenterX, y: doorCenterY },
    outsideDoor,
    { x: doorCenterX, y: beltLaneY },
    { x: base.index % 2 === 0 ? rightPlazaX : leftPlazaX, y: beltLaneY },
    { x: raidDoorX, y: raidOutsideY },
    { x: base.index % 2 === 0 ? leftPlazaX : rightPlazaX, y: beltLaneY },
    outsideDoor,
    { x: doorCenterX, y: doorCenterY },
  ];
}

/**
 * Deterministic 6-player movement simulation for local rendering & FPS tests.
 * Only instantiated when ?mock=1 is set.
 */
export class MockPlayerSimulation {
  private readonly arena: ArenaContract;
  private readonly agents: MockAgent[];
  private localIndex = 0;

  constructor(arena: ArenaContract = ARENA_CONTRACT) {
    this.arena = arena;
    this.agents = arena.bases.map((base, idx) => {
      const waypoints = buildPatrolWaypoints(base, arena);
      // Stagger starting waypoints so all 6 players immediately show lively arena motion
      const startWpIdx = idx === 0 ? 2 : (idx % 4) + 1;
      const startPos = waypoints[startWpIdx] ?? base.spawn;
      return {
        id: `mock-player-${base.index}`,
        name: MOCK_NAMES[idx % MOCK_NAMES.length],
        baseIndex: base.index,
        x: startPos.x,
        y: startPos.y,
        facingX: 0,
        facingY: base.side === "top" ? 1 : -1,
        waypoints,
        waypointIndex: (startWpIdx + 1) % waypoints.length,
        carrying: idx === 2,
      };
    });
  }

  public getLocalPlayerId(): string {
    return this.agents[this.localIndex]?.id ?? "mock-player-0";
  }

  public setLocalIndex(index: number): void {
    if (this.agents.length === 0) return;
    this.localIndex = ((index % this.agents.length) + this.agents.length) % this.agents.length;
  }

  public cycleLocalPlayer(): string {
    this.setLocalIndex(this.localIndex + 1);
    return this.getLocalPlayerId();
  }

  public step(deltaMs: number): readonly PlayerRenderState[] {
    const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));

    for (const agent of this.agents) {
      const target = agent.waypoints[agent.waypointIndex];
      const dx = target.x - agent.x;
      const dy = target.y - agent.y;
      const dist = Math.hypot(dx, dy);

      const speed = agent.carrying ? CARRYING_SPEED_PX_PER_SEC : BASE_SPEED_PX_PER_SEC;
      const maxMove = speed * dtSec;

      if (dist <= maxMove || dist < 1) {
        if (!isWallPx(target.x, target.y, this.arena)) {
          agent.x = target.x;
          agent.y = target.y;
        }
        agent.waypointIndex = (agent.waypointIndex + 1) % agent.waypoints.length;
        // Toggle carrying briefly on return legs for visual variety
        if (agent.waypointIndex === 6) {
          agent.carrying = true;
        } else if (agent.waypointIndex === 0) {
          agent.carrying = false;
        }
      } else {
        const nx = dx / dist;
        const ny = dy / dist;
        const nextX = agent.x + nx * maxMove;
        const nextY = agent.y + ny * maxMove;

        if (!isWallPx(nextX, nextY, this.arena)) {
          agent.x = nextX;
          agent.y = nextY;
          agent.facingX = nx;
          agent.facingY = ny;
        } else {
          // Advance waypoint if blocked
          agent.waypointIndex = (agent.waypointIndex + 1) % agent.waypoints.length;
        }
      }
    }

    return this.getSnapshot();
  }

  public getSnapshot(): readonly PlayerRenderState[] {
    return this.agents.map((agent, idx) => ({
      id: agent.id,
      name: agent.name,
      baseIndex: agent.baseIndex,
      x: agent.x,
      y: agent.y,
      isLocal: idx === this.localIndex,
      carrying: agent.carrying,
      facingX: agent.facingX,
      facingY: agent.facingY,
    }));
  }
}
