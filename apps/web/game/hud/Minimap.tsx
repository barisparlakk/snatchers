"use client";

import { memo, useEffect, useId, useMemo, useState } from "react";
import { DEPOT_COLORS, getBaseColorTheme } from "../render/palette";
import type { ArenaContract } from "../render/types";
import {
  buildMinimapAriaLabel,
  computeMinimapBeltMarks,
  computeMinimapLayout,
  extractWallRects,
  projectRectToMinimap,
  projectToMinimap,
  wallRectsToSvgPath,
  type MinimapLayout,
} from "./minimapMath";
import styles from "./minimap.module.css";

const COMPACT_MEDIA_QUERY = "(max-width: 640px)";
const DEFAULT_VIEWPORT = { w: 1280, h: 800 } as const;

export interface MinimapPlayer {
  id: string;
  baseIndex: number;
  x: number;
  y: number;
  isLocal: boolean;
  carrying?: boolean;
}

export interface MinimapProps {
  arena: ArenaContract;
  players: readonly MinimapPlayer[];
  bases: readonly { baseIndex: number; locked: boolean }[];
  localBaseIndex: number | null;
}

interface StaticArenaLayerProps {
  readonly arena: ArenaContract;
  readonly layout: MinimapLayout;
  readonly localBaseIndex: number | null;
}

const StaticArenaLayer = memo(function StaticArenaLayer({
  arena,
  layout,
  localBaseIndex,
}: StaticArenaLayerProps) {
  const wallRects = useMemo(() => extractWallRects(arena), [arena]);

  const geometry = useMemo(() => {
    const innerRect = {
      x: layout.padding,
      y: layout.padding,
      w: Math.max(1, layout.width - layout.padding * 2),
      h: Math.max(1, layout.height - layout.padding * 2),
    };
    const plazaRect = projectRectToMinimap(arena.plaza.pxRect, layout);
    const wallPath = wallRectsToSvgPath(wallRects, layout);

    const bases = arena.bases.map((base) => ({
      index: base.index,
      outer: projectRectToMinimap(base.pxRect, layout),
      interior: projectRectToMinimap(base.interiorPxRect, layout),
      theme: getBaseColorTheme(base.index),
    }));

    // Build outward-pointing direction chevrons on each half of the centre-out belt
    // and a compact centre spawn hatch marker from arena.belt.spawnPx.
    const beltMarks = computeMinimapBeltMarks(arena.belt, layout);

    return {
      innerRect,
      plazaRect,
      beltMarks,
      wallPath,
      bases,
    };
  }, [arena, layout, wallRects]);

  return (
    <g data-testid="minimap-static-layer">
      {/* Asphalt yard background */}
      <rect
        x={geometry.innerRect.x}
        y={geometry.innerRect.y}
        width={geometry.innerRect.w}
        height={geometry.innerRect.h}
        fill={DEPOT_COLORS.asphaltHex}
      />

      {/* Subtle yard plaza boundary (decorative spatial marking) */}
      <rect
        x={geometry.plazaRect.x}
        y={geometry.plazaRect.y}
        width={geometry.plazaRect.w}
        height={geometry.plazaRect.h}
        fill="none"
        stroke={DEPOT_COLORS.yardLineHex}
        strokeWidth={0.75}
        strokeDasharray="3 2"
      />

      {/* Six crew bases tinted with their crew rimHex */}
      {geometry.bases.map((base) => {
        const isLocal = localBaseIndex !== null && base.index === localBaseIndex;
        return (
          <g key={base.index}>
            <rect
              x={base.interior.x}
              y={base.interior.y}
              width={base.interior.w}
              height={base.interior.h}
              fill={base.theme.rimHex}
              fillOpacity={isLocal ? 0.3 : 0.16}
              stroke={base.theme.rimHex}
              strokeWidth={isLocal ? 1.6 : 0.9}
              strokeOpacity={isLocal ? 1 : 0.85}
            />
          </g>
        );
      })}

      {/* Merged arena walls as a single compact SVG path */}
      <path d={geometry.wallPath} fill={DEPOT_COLORS.chalkMutedHex} />

      {/* Stronger outline around the local crew's base */}
      {geometry.bases.map((base) => {
        if (localBaseIndex === null || base.index !== localBaseIndex) {
          return null;
        }
        return (
          <rect
            key={`local-outline-${base.index}`}
            x={base.outer.x}
            y={base.outer.y}
            width={base.outer.w}
            height={base.outer.h}
            fill="none"
            stroke={base.theme.rimHex}
            strokeWidth={1.8}
          />
        );
      })}

      {/* Conveyor belt strip with outward centre-out chevrons and spawn hatch mark */}
      <rect
        x={geometry.beltMarks.beltRect.x}
        y={geometry.beltMarks.displayY}
        width={geometry.beltMarks.beltRect.w}
        height={geometry.beltMarks.displayH}
        fill={DEPOT_COLORS.inkHex}
        stroke={DEPOT_COLORS.sodiumHex}
        strokeWidth={1}
      />
      {geometry.beltMarks.chevrons.map((chevron, idx) => (
        <path
          key={idx}
          d={chevron.path}
          fill="none"
          stroke={DEPOT_COLORS.sodiumHex}
          strokeWidth={1.2}
          strokeLinecap="square"
          strokeLinejoin="miter"
          data-belt-chevron={chevron.direction}
        />
      ))}
      <g data-testid="minimap-belt-spawn">
        <rect
          x={geometry.beltMarks.spawnBox.x}
          y={geometry.beltMarks.spawnBox.y}
          width={geometry.beltMarks.spawnBox.w}
          height={geometry.beltMarks.spawnBox.h}
          fill={DEPOT_COLORS.inkHex}
          stroke={DEPOT_COLORS.sodiumHex}
          strokeWidth={1.15}
        />
        <rect
          x={geometry.beltMarks.spawnCore.x}
          y={geometry.beltMarks.spawnCore.y}
          width={geometry.beltMarks.spawnCore.w}
          height={geometry.beltMarks.spawnCore.h}
          fill={DEPOT_COLORS.chalkHex}
        />
      </g>
    </g>
  );
});

interface DoorsLayerProps {
  readonly arena: ArenaContract;
  readonly layout: MinimapLayout;
  readonly bases: readonly { baseIndex: number; locked: boolean }[];
}

const DoorsLayer = memo(function DoorsLayer({ arena, layout, bases }: DoorsLayerProps) {
  const lockedSet = useMemo(() => {
    const locked = new Set<number>();
    for (const base of bases) {
      if (base.locked) {
        locked.add(base.baseIndex);
      }
    }
    return locked;
  }, [bases]);

  return (
    <g data-testid="minimap-doors-layer">
      {arena.bases.map((base) => {
        const door = projectRectToMinimap(base.door.pxRect, layout);
        const isLocked = lockedSet.has(base.index);
        const theme = getBaseColorTheme(base.index);
        const barH = Math.max(isLocked ? 3.2 : 2, door.h);
        const barY = door.y + (door.h - barH) / 2;
        const barW = Math.max(4, door.w + (isLocked ? 2 : 0));
        const barX = door.x - (isLocked ? 1 : 0);

        if (isLocked) {
          return (
            <rect
              key={base.index}
              x={barX}
              y={barY}
              width={barW}
              height={barH}
              fill={DEPOT_COLORS.sodiumHex}
              stroke={DEPOT_COLORS.inkHex}
              strokeWidth={0.75}
              data-locked="true"
            />
          );
        }

        return (
          <line
            key={base.index}
            x1={door.x}
            y1={door.y + door.h / 2}
            x2={door.x + Math.max(4, door.w)}
            y2={door.y + door.h / 2}
            stroke={theme.rimHex}
            strokeWidth={1.4}
            strokeOpacity={0.85}
            data-locked="false"
          />
        );
      })}
    </g>
  );
});

function clampCoord(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function buildDiamondPoints(cx: number, cy: number, radius: number): string {
  return `${cx.toFixed(2)},${(cy - radius).toFixed(2)} ${(cx + radius).toFixed(2)},${cy.toFixed(2)} ${cx.toFixed(2)},${(cy + radius).toFixed(2)} ${(cx - radius).toFixed(2)},${cy.toFixed(2)}`;
}

export function Minimap({ arena, players, bases, localBaseIndex }: MinimapProps) {
  const mapRegionId = useId();
  const [viewport, setViewport] = useState<{ w: number; h: number }>(DEFAULT_VIEWPORT);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const syncViewport = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    syncViewport();

    const mql = window.matchMedia(COMPACT_MEDIA_QUERY);
    const onMediaChange = (event: MediaQueryListEvent) => {
      if (!event.matches) {
        setCollapsed(false);
      }
    };

    window.addEventListener("resize", syncViewport);
    mql.addEventListener("change", onMediaChange);
    return () => {
      window.removeEventListener("resize", syncViewport);
      mql.removeEventListener("change", onMediaChange);
    };
  }, []);

  const layout = useMemo(
    () => computeMinimapLayout(viewport.w, viewport.h, arena.widthPx, arena.heightPx),
    [viewport.w, viewport.h, arena.widthPx, arena.heightPx],
  );

  const ariaLabel = buildMinimapAriaLabel(players.length, localBaseIndex);
  const isCompact = layout.width <= 130;
  const minX = layout.padding + 2;
  const maxX = Math.max(minX, layout.width - layout.padding - 2);
  const minY = layout.padding + 2;
  const maxY = Math.max(minY, layout.height - layout.padding - 2);

  // Draw non-local players first so the local player dot stays clearly on top.
  const orderedPlayers = useMemo(() => {
    const others: MinimapPlayer[] = [];
    const locals: MinimapPlayer[] = [];
    for (const player of players) {
      if (player.isLocal) {
        locals.push(player);
      } else {
        others.push(player);
      }
    }
    return [...others, ...locals];
  }, [players]);

  return (
    <aside
      className={collapsed ? `${styles.root} ${styles.rootCollapsed}` : styles.root}
      aria-label="Arena minimap"
      data-testid="depot-minimap"
    >
      <div className={styles.frame}>
        <button
          type="button"
          className={styles.toggle}
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          aria-controls={mapRegionId}
          data-testid="minimap-toggle"
        >
          <span>Map</span>
          <svg
            className={
              collapsed ? styles.toggleChevron : `${styles.toggleChevron} ${styles.toggleChevronOpen}`
            }
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M3 5L7 9L11 5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="square"
            />
          </svg>
        </button>

        {!collapsed && (
          <div id={mapRegionId} className={styles.svgWrap}>
            <svg
              className={styles.svg}
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-label={ariaLabel}
              data-testid="minimap-svg"
            >
              <rect
                x={0}
                y={0}
                width={layout.width}
                height={layout.height}
                fill={DEPOT_COLORS.panelHex}
              />

              <StaticArenaLayer
                arena={arena}
                layout={layout}
                localBaseIndex={localBaseIndex}
              />

              <DoorsLayer arena={arena} layout={layout} bases={bases} />

              <g data-testid="minimap-players-layer">
                {orderedPlayers.map((player) => {
                  const raw = projectToMinimap({ x: player.x, y: player.y }, layout);
                  const cx = clampCoord(raw.x, minX, maxX);
                  const cy = clampCoord(raw.y, minY, maxY);
                  const theme = getBaseColorTheme(player.baseIndex);

                  const carryRadius = player.isLocal
                    ? isCompact
                      ? 6.4
                      : 7.4
                    : isCompact
                      ? 5.0
                      : 5.8;

                  return (
                    <g key={player.id} data-player-id={player.id}>
                      {player.carrying && (
                        <>
                          <polygon
                            points={buildDiamondPoints(cx, cy, carryRadius)}
                            fill="none"
                            stroke={DEPOT_COLORS.inkHex}
                            strokeWidth={2.4}
                          />
                          <polygon
                            points={buildDiamondPoints(cx, cy, carryRadius)}
                            fill="none"
                            stroke={DEPOT_COLORS.sodiumHex}
                            strokeWidth={1.35}
                          />
                        </>
                      )}

                      {player.isLocal ? (
                        <>
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isCompact ? 5.1 : 5.9}
                            fill={DEPOT_COLORS.inkHex}
                          />
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isCompact ? 4.2 : 4.9}
                            fill={DEPOT_COLORS.chalkHex}
                          />
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isCompact ? 2.7 : 3.2}
                            fill={theme.rimHex}
                          />
                        </>
                      ) : (
                        <>
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isCompact ? 3.4 : 4.0}
                            fill={DEPOT_COLORS.inkHex}
                          />
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isCompact ? 2.4 : 2.9}
                            fill={theme.rimHex}
                          />
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>
        )}
      </div>
    </aside>
  );
}
