"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Hud, isHudMockEnabled, useMockHud } from "@/game/hud";
import type {
  Arena3DController,
  Arena3DMode,
  Arena3DQuality,
} from "@/game/render3d/Arena3DController";
import { resolvePlayQuality } from "@/game/render3d/liveCamera";
import type { GameHandle, SceneKey } from "@/game/types";
import { Arena3DProvider, useArena3D, type Arena3DContextValue } from "./Arena3DContext";
import { ArenaOverlays } from "./ArenaOverlays";
import "@/game/render3d/labels3d.css";
import styles from "./play.module.css";

export { Arena3DProvider, useArena3D, type Arena3DContextValue };

interface PlayClientProps {
  roomId: string;
  children?: ReactNode;
}

interface ClientRuntimeFlags {
  readonly mockEnabled: boolean;
  readonly quality: Arena3DQuality;
}

function readClientRuntimeFlags(): ClientRuntimeFlags {
  const search = window.location.search;
  const isCoarsePointer =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  return {
    mockEnabled: isHudMockEnabled(search),
    quality: resolvePlayQuality(search, isCoarsePointer),
  };
}

export function PlayClient({ roomId, children }: PlayClientProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<Arena3DController | null>(null);

  const [activeScene, setActiveScene] = useState<SceneKey | "Mounting">("Mounting");
  const [paused, setPaused] = useState(false);
  const [runtimeFlags, setRuntimeFlags] = useState<ClientRuntimeFlags | null>(null);
  const [controller, setController] = useState<Arena3DController | null>(null);
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    setRuntimeFlags(readClientRuntimeFlags());
  }, []);

  const mockEnabled = runtimeFlags?.mockEnabled ?? false;
  const quality: Arena3DQuality = runtimeFlags?.quality ?? "high";
  const mode: Arena3DMode = mockEnabled ? "diorama" : "live";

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

  useEffect(() => {
    if (activeScene !== "Game" || runtimeFlags === null) {
      controllerRef.current = null;
      setController(null);
      setArenaError(null);
      return;
    }

    const stage = stageRef.current;
    if (!stage) return;

    let cancelled = false;
    let instance: Arena3DController | null = null;

    void import("@/game/render3d/Arena3DController")
      .then(({ Arena3DController: Controller }) => {
        if (cancelled) return;
        instance = new Controller(stage, {
          mode,
          quality,
        });
        controllerRef.current = instance;
        setController(instance);
        setArenaError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        controllerRef.current = null;
        setController(null);
        const detail = err instanceof Error && err.message.trim().length > 0 ? err.message : null;
        setArenaError(detail ?? "WebGL context could not be initialized.");
      });

    return () => {
      cancelled = true;
      if (instance) {
        instance.dispose();
        if (controllerRef.current === instance) {
          controllerRef.current = null;
        }
        instance = null;
      }
      setController(null);
    };
  }, [activeScene, runtimeFlags, mode, quality, retryToken]);

  const contextValue = useMemo<Arena3DContextValue>(
    () => ({
      controllerRef,
      controller,
      mode,
      quality,
    }),
    [controller, mode, quality],
  );

  return (
    <Arena3DProvider value={contextValue}>
      <main
        className={styles.viewport}
        data-room={roomId}
        data-scene={activeScene}
        data-paused={paused ? "true" : "false"}
        data-arena-mode={mode}
        aria-label={`Snatchers room ${roomId}`}
      >
        <div ref={containerRef} className={styles.canvasHost} />

        {activeScene === "Game" ? (
          <div
            ref={stageRef}
            className={styles.arenaStage}
            data-testid="arena3d-stage"
            aria-label={`Snatchers 3D arena for room ${roomId}`}
          />
        ) : null}

        {activeScene === "Game" && mockEnabled && mockHud.model !== null ? (
          <Hud model={mockHud.model} onLock={mockHud.onLock} tagId={roomId} />
        ) : null}

        {activeScene === "Game" && arenaError !== null ? (
          <section
            className={styles.errorBanner}
            role="alert"
            aria-live="assertive"
            aria-labelledby="arena3d-error-title"
          >
            <h2 id="arena3d-error-title" className={styles.errorTitle}>
              3D yard unavailable
            </h2>
            <p className={styles.errorBody}>
              WebGL could not start on this browser. Enable hardware acceleration or reload, or
              press L to return to the dispatch board.
            </p>
            <p className={styles.errorDetail}>{arenaError}</p>
            <div className={styles.errorActions}>
              <button
                type="button"
                className={styles.errorButton}
                onClick={() => {
                  setArenaError(null);
                  setRetryToken((value) => value + 1);
                }}
              >
                Retry 3D view
              </button>
            </div>
          </section>
        ) : null}

        {activeScene === "Game" ? <ArenaOverlays /> : null}

        {children}

        <span className={styles.srOnly} aria-live="polite">
          Scene: {activeScene}
          {paused ? " (paused)" : ""}
        </span>
      </main>
    </Arena3DProvider>
  );
}
