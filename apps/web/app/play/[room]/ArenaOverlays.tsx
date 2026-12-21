"use client";

import { useEffect, useState } from "react";
import { Minimap, type MinimapPlayer } from "@/game/hud";
import { ARENA_CONTRACT } from "@/game/render/arenaData";
import { TouchControls } from "@/game/touch";
import { useArena3D } from "./Arena3DContext";

const MINIMAP_REFRESH_MS = 100;

interface MinimapSnapshot {
  readonly players: readonly MinimapPlayer[];
  readonly bases: readonly { baseIndex: number; locked: boolean }[];
  readonly localBaseIndex: number | null;
}

const EMPTY_SNAPSHOT: MinimapSnapshot = { players: [], bases: [], localBaseIndex: null };

/**
 * Minimap and touch controls for the 3D arena. Both read from the mounted
 * Arena3DController, so they only show what the arena is actually rendering.
 */
export function ArenaOverlays() {
  const arena = useArena3D();
  const controller = arena?.controller ?? null;
  const [snapshot, setSnapshot] = useState<MinimapSnapshot>(EMPTY_SNAPSHOT);

  useEffect(() => {
    if (!controller) {
      setSnapshot(EMPTY_SNAPSHOT);
      return;
    }

    const refresh = () => {
      setSnapshot({
        players: controller.getPlayersSnapshot().map((player) => ({
          id: player.id,
          baseIndex: player.baseIndex,
          x: player.x,
          y: player.y,
          isLocal: Boolean(player.isLocal),
          carrying: Boolean(player.carrying),
        })),
        bases: controller.getBaseLockStates(),
        localBaseIndex: controller.getLocalBaseIndex(),
      });
    };

    refresh();
    const timer = window.setInterval(refresh, MINIMAP_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [controller]);

  if (!controller) return null;

  return (
    <>
      <Minimap
        arena={ARENA_CONTRACT}
        players={snapshot.players}
        bases={snapshot.bases}
        localBaseIndex={snapshot.localBaseIndex}
      />
      <TouchControls inputState={controller.getInputState()} />
    </>
  );
}
