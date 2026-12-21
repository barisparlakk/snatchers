"use client";

import { useEffect, useRef, useState } from "react";
import { Hud, isHudMockEnabled, useMockHud } from "@/game/hud";
import type { GameHandle, SceneKey } from "@/game/types";
import styles from "./play.module.css";

interface PlayClientProps {
  roomId: string;
}

export function PlayClient({ roomId }: PlayClientProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [activeScene, setActiveScene] = useState<SceneKey | "Mounting">("Mounting");
  const [paused, setPaused] = useState(false);
  const [mockEnabled, setMockEnabled] = useState(false);

  useEffect(() => {
    setMockEnabled(isHudMockEnabled(window.location.search));
  }, []);

  const mockHud = useMockHud(activeScene === "Game" && mockEnabled);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let handle: GameHandle | null = null;

    void Promise.all([
      import("@/game/createGame"),
      import("@/game/ui/fonts").then(({ loadGameFonts }) => loadGameFonts()),
    ]).then(([{ createGame }]) => {
      if (cancelled) return;
      handle = createGame(container, {
        roomId,
        onSceneChange: (scene) => {
          if (!cancelled) {
            setActiveScene(scene);
          }
        },
        onPauseChange: (isPaused) => {
          if (!cancelled) {
            setPaused(isPaused);
          }
        },
      });
    });

    return () => {
      cancelled = true;
      handle?.destroy();
      handle = null;
    };
  }, [roomId]);

  return (
    <main
      className={styles.viewport}
      data-room={roomId}
      data-scene={activeScene}
      data-paused={paused ? "true" : "false"}
      aria-label={`Snatchers room ${roomId}`}
    >
      <div ref={containerRef} className={styles.canvasHost} />
      {activeScene === "Game" && mockEnabled && mockHud.model !== null && (
        <Hud model={mockHud.model} onLock={mockHud.onLock} tagId={roomId} />
      )}
      <span className={styles.srOnly} aria-live="polite">
        Scene: {activeScene}
        {paused ? " (paused)" : ""}
      </span>
    </main>
  );
}
