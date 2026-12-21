"use client";

import { useEffect, useRef, useState } from "react";
import { RARITIES, type RarityId } from "shared";
import { RARITY_VISUALS } from "@/game/render3d/shaders/rarityVisuals";
import type { Creatures3DStage, Creatures3DStats } from "./Creatures3DStage";
import styles from "./creatures3d.module.css";

function parseInitialParams(): {
  rarity: RarityId;
  reducedMotionOverride: boolean | undefined;
  carried: boolean;
} {
  if (typeof window === "undefined") {
    return { rarity: 0, reducedMotionOverride: undefined, carried: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rarityParam = params.get("rarity")?.toLowerCase();
  const matchedRarity = RARITIES.find(
    (r) => r.key === rarityParam || String(r.id) === rarityParam,
  );
  const reducedParam = params.get("reducedMotion");
  const reducedMotionOverride =
    reducedParam === "1" || reducedParam === "true"
      ? true
      : reducedParam === "0" || reducedParam === "false"
        ? false
        : undefined;
  const carried = params.get("carried") === "1" || params.get("carried") === "true";

  return {
    rarity: matchedRarity?.id ?? 0,
    reducedMotionOverride,
    carried,
  };
}

export function Creatures3DClient() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Creatures3DStage | null>(null);

  const [readyParams, setReadyParams] = useState<{
    rarity: RarityId;
    reducedMotionOverride: boolean | undefined;
    carried: boolean;
  } | null>(null);
  const [rarity, setRarity] = useState<RarityId>(0);
  const [carried, setCarried] = useState<boolean>(false);
  const [stats, setStats] = useState<Creatures3DStats | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const parsed = parseInitialParams();
    setRarity(parsed.rarity);
    setCarried(parsed.carried);
    setReadyParams(parsed);
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !readyParams) return;

    let cancelled = false;
    let stage: Creatures3DStage | null = null;

    void import("./Creatures3DStage")
      .then(({ Creatures3DStage: Stage }) => {
        if (cancelled) return;
        stage = new Stage(container, {
          initialRarity: readyParams.rarity,
          reducedMotionOverride: readyParams.reducedMotionOverride,
          initialCarried: readyParams.carried,
          onStats: (next) => {
            if (!cancelled) {
              setStats(next);
            }
          },
        });
        stageRef.current = stage;
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : "Could not initialize 3D creature stage.",
          );
        }
      });

    return () => {
      cancelled = true;
      stage?.dispose();
      stageRef.current = null;
    };
  }, [readyParams]);

  const handleRaritySelect = (nextRarity: RarityId) => {
    setRarity(nextRarity);
    stageRef.current?.setRarity(nextRarity);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      const rarityDef = RARITIES.find((r) => r.id === nextRarity);
      if (rarityDef && nextRarity !== 0) {
        url.searchParams.set("rarity", rarityDef.key);
      } else {
        url.searchParams.delete("rarity");
      }
      window.history.replaceState(null, "", url.toString());
    }
  };

  const handleToggleCarried = () => {
    const next = !carried;
    setCarried(next);
    stageRef.current?.setCarried(next);
  };

  return (
    <main className={styles.viewport}>
      <header className={styles.topBar}>
        <div className={styles.brandBlock}>
          <h1 className={styles.title}>Creatures 3D</h1>
          <p className={styles.subtitle}>12 species across 4 mutations</p>
        </div>

        <div className={styles.controls}>
          <div className={styles.rarityGroup} role="group" aria-label="Select creature rarity">
            {RARITIES.map((item) => {
              const active = rarity === item.id;
              const swatch = RARITY_VISUALS[item.id].badgeHex;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={active ? styles.rarityButtonActive : styles.rarityButton}
                  aria-pressed={active}
                  data-rarity={item.key}
                  onClick={() => handleRaritySelect(item.id)}
                >
                  <span
                    className={styles.rarityDot}
                    style={{ backgroundColor: swatch }}
                    aria-hidden="true"
                  />
                  <span>{item.name}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className={carried ? styles.modeButtonActive : styles.modeButton}
            aria-pressed={carried}
            onClick={handleToggleCarried}
          >
            {carried ? "Carried wobble" : "Idle bob"}
          </button>

          <dl className={styles.metrics} aria-label="Renderer performance">
            <div className={styles.metricCell}>
              <dt>FPS</dt>
              <dd data-testid="creatures3d-fps">{stats ? stats.fps : "--"}</dd>
            </div>
            <div className={styles.metricCell}>
              <dt>Calls</dt>
              <dd data-testid="creatures3d-calls">{stats ? stats.calls : "--"}</dd>
            </div>
          </dl>
        </div>
      </header>

      <div
        ref={mountRef}
        className={styles.stage}
        aria-label="3D grid showing all 12 creature species across None, Gold, Diamond, and Rainbow mutations"
      />

      {errorMessage ? (
        <div className={styles.errorBanner} role="alert">
          {errorMessage}
        </div>
      ) : null}
    </main>
  );
}
