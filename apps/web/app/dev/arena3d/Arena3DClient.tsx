"use client";

import { useEffect, useRef, useState } from "react";
import { Hud, useMockHud } from "@/game/hud";
import type {
  Arena3DController,
  Arena3DQuality,
  Arena3DStats,
} from "@/game/render3d/Arena3DController";
import "@/game/render3d/labels3d.css";
import styles from "./arena3d.module.css";

interface DevQueryFlags {
  readonly quality: Arena3DQuality;
  readonly showStats: boolean;
}

function readFlagsFromLocation(): DevQueryFlags {
  if (typeof window === "undefined") {
    return { quality: "high", showStats: false };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    quality: params.get("q") === "low" ? "low" : "high",
    showStats: params.get("stats") === "1",
  };
}

export function Arena3DClient() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [quality, setQuality] = useState<Arena3DQuality | null>(null);
  const [showStats, setShowStats] = useState(false);
  const [stats, setStats] = useState<Arena3DStats | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Mount the real depot HUD (read-only mock feed) so the art pass is judged with live HUD chrome
  const { model: hudModel, onLock } = useMockHud(true);

  useEffect(() => {
    const flags = readFlagsFromLocation();
    setQuality(flags.quality);
    setShowStats(flags.showStats);
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || quality === null) return;

    let cancelled = false;
    let controller: Arena3DController | null = null;

    void import("@/game/render3d/Arena3DController")
      .then(({ Arena3DController: Controller }) => {
        if (cancelled) return;
        controller = new Controller(container, {
          mode: "diorama",
          quality,
          onStats: (nextStats) => {
            if (!cancelled) {
              setStats(nextStats);
            }
          },
        });
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to initialize 3D arena renderer.",
          );
        }
      });

    return () => {
      cancelled = true;
      controller?.dispose();
    };
  }, [quality]);

  const toggleQuality = () => {
    const next: Arena3DQuality = quality === "low" ? "high" : "low";
    setQuality(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next === "low") {
        url.searchParams.set("q", "low");
      } else {
        url.searchParams.delete("q");
      }
      window.history.replaceState(null, "", url.toString());
    }
  };

  return (
    <main className={styles.viewport}>
      <div
        ref={mountRef}
        className={styles.stage}
        aria-label="Snatchers 3D arena diorama"
      />

      {hudModel ? <Hud model={hudModel} onLock={onLock} tagId="arena3d-dev" /> : null}

      {showStats ? (
        <aside className={styles.statsPanel} aria-label="Renderer diagnostics">
          <div className={styles.statsHeader}>
            <span className={styles.statsTitle}>Arena 3D</span>
            <button
              type="button"
              className={styles.qualityButton}
              onClick={toggleQuality}
              aria-label={`Switch quality mode (current: ${quality ?? "high"})`}
            >
              {quality === "low" ? "Low (?q=low)" : "High"}
            </button>
          </div>

          <dl className={styles.statsGrid}>
            <div className={styles.statCell}>
              <dt>FPS</dt>
              <dd data-testid="stats-fps">{stats ? stats.fps : "--"}</dd>
            </div>
            <div className={styles.statCell}>
              <dt>Calls</dt>
              <dd data-testid="stats-calls">{stats ? stats.calls : "--"}</dd>
            </div>
            <div className={styles.statCell}>
              <dt>Tris</dt>
              <dd data-testid="stats-tris">
                {stats ? stats.triangles.toLocaleString("en-US") : "--"}
              </dd>
            </div>
          </dl>

          <div className={styles.statsFoot}>
            <span>WASD walk · C carry{stats?.carrying ? " (on)" : ""}</span>
            {stats ? (
              <span className={styles.coords}>
                {stats.playerPx.x}, {stats.playerPx.y}
              </span>
            ) : null}
          </div>
        </aside>
      ) : null}

      {errorMessage ? (
        <div className={styles.errorBanner} role="alert">
          {errorMessage}
        </div>
      ) : null}
    </main>
  );
}
