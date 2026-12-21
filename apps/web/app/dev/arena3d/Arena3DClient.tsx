"use client";

import { useEffect, useRef, useState } from "react";
import type { Arena3DController, Arena3DQuality, Arena3DStats } from "@/game/render3d/Arena3DController";
import styles from "./arena3d.module.css";

function readQualityFromLocation(): Arena3DQuality {
  if (typeof window === "undefined") return "high";
  const params = new URLSearchParams(window.location.search);
  return params.get("q") === "low" ? "low" : "high";
}

export function Arena3DClient() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [quality, setQuality] = useState<Arena3DQuality | null>(null);
  const [stats, setStats] = useState<Arena3DStats | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setQuality(readQualityFromLocation());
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
          <span>WASD / Arrows to walk</span>
          {stats ? (
            <span className={styles.coords}>
              {stats.playerPx.x}, {stats.playerPx.y}
            </span>
          ) : null}
        </div>
      </aside>

      {errorMessage ? (
        <div className={styles.errorBanner} role="alert">
          {errorMessage}
        </div>
      ) : null}
    </main>
  );
}
