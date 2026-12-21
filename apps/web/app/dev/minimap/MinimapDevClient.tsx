"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Hud, Minimap, useMockHud, type MinimapPlayer } from "../../../game/hud";
import { ARENA_CONTRACT } from "../../../game/render/arenaData";
import { MockPlayerSimulation } from "../../../game/render/mockSimulation";
import type { PlayerRenderState } from "../../../game/render/types";
import styles from "./minimapDev.module.css";

const SIM_STEP_INTERVAL_MS = 50;

function toMinimapPlayers(snapshot: readonly PlayerRenderState[]): MinimapPlayer[] {
  return snapshot.map((player) => ({
    id: player.id,
    baseIndex: player.baseIndex,
    x: player.x,
    y: player.y,
    isLocal: Boolean(player.isLocal),
    carrying: player.carrying,
  }));
}

export function MinimapDevClient() {
  const { model, onLock } = useMockHud(true);
  const simRef = useRef<MockPlayerSimulation | null>(null);
  const [players, setPlayers] = useState<MinimapPlayer[]>(() => {
    const initialSim = new MockPlayerSimulation(ARENA_CONTRACT);
    simRef.current = initialSim;
    return toMinimapPlayers(initialSim.getSnapshot());
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const sim = simRef.current ?? new MockPlayerSimulation(ARENA_CONTRACT);
    simRef.current = sim;

    let rafId = 0;
    let lastFrameMs = performance.now();
    let accumMs = 0;

    const tick = (nowMs: number) => {
      const deltaMs = Math.min(100, Math.max(0, nowMs - lastFrameMs));
      lastFrameMs = nowMs;
      accumMs += deltaMs;

      if (accumMs >= SIM_STEP_INTERVAL_MS) {
        const snapshot = sim.step(accumMs);
        accumMs = 0;
        setPlayers(toMinimapPlayers(snapshot));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  const localBaseIndex = model?.localBaseIndex ?? 0;
  const localDoorLocked = model?.lock.state === "active";

  const bases = useMemo(
    () =>
      ARENA_CONTRACT.bases.map((base) => ({
        baseIndex: base.index,
        locked: (base.index === localBaseIndex && localDoorLocked) || base.index === 3,
      })),
    [localBaseIndex, localDoorLocked],
  );

  return (
    <main className={styles.stage} aria-label="Minimap and HUD layout preview">
      <div className={styles.backdrop} aria-hidden="true" />
      {model && <Hud model={model} onLock={onLock} tagId="dev-minimap" />}
      <Minimap
        arena={ARENA_CONTRACT}
        players={players}
        bases={bases}
        localBaseIndex={localBaseIndex}
      />
    </main>
  );
}
