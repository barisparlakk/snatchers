"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Hud, useMockHud } from "@/game/hud";
import { InputState } from "@/game/input/inputState";
import type { GameAction, MoveVector } from "@/game/input/types";
import { TouchControls } from "@/game/touch";
import styles from "./touchDev.module.css";

interface LastActionRecord {
  readonly action: GameAction;
  readonly count: number;
  readonly timestamp: number;
}

function formatAxis(value: number): string {
  const cleaned = Math.abs(value) < 0.005 ? 0 : value;
  return `${cleaned >= 0 ? "+" : ""}${cleaned.toFixed(2)}`;
}

export function TouchDevClient() {
  const inputState = useMemo(() => new InputState(), []);
  const { model: hudModel, onLock } = useMockHud(true);

  const [forceVisible, setForceVisible] = useState(true);
  const [vector, setVector] = useState<MoveVector>({ x: 0, y: 0 });
  const [lastAction, setLastAction] = useState<LastActionRecord | null>(null);
  const [runnerOffset, setRunnerOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const actionCountRef = useRef(0);
  const runnerPosRef = useRef({ x: 0, y: 0 });

  // Allow ?force=0 on this dev page to verify fine-pointer auto-hiding directly in browser tests.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("force") === "0") {
      setForceVisible(false);
    }
  }, []);

  // Subscribe to InputState actions (both touch buttons and keyboard)
  useEffect(() => {
    const unsubscribe = inputState.onAction((event) => {
      actionCountRef.current += 1;
      setLastAction({
        action: event.action,
        count: actionCountRef.current,
        timestamp: event.timestamp,
      });
      if (event.action === "lockDoor") {
        onLock();
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      inputState.handleKeyDown({
        code: event.code,
        key: event.key,
        repeat: event.repeat,
        timestamp: event.timeStamp,
      });
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      inputState.handleKeyUp({
        code: event.code,
        key: event.key,
      });
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    return () => {
      unsubscribe();
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      inputState.clear();
    };
  }, [inputState, onLock]);

  // Poll InputState.getMoveVector() each animation frame to drive readout + yard marker
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const current = inputState.getMoveVector();
      setVector((prev) =>
        Math.abs(prev.x - current.x) > 0.002 || Math.abs(prev.y - current.y) > 0.002
          ? current
          : prev,
      );

      if (current.x !== 0 || current.y !== 0) {
        const speedPxPerSec = 96;
        const limitPx = 56;
        const nextX = Math.max(
          -limitPx,
          Math.min(limitPx, runnerPosRef.current.x + current.x * speedPxPerSec * dt),
        );
        const nextY = Math.max(
          -limitPx,
          Math.min(limitPx, runnerPosRef.current.y + current.y * speedPxPerSec * dt),
        );
        runnerPosRef.current = { x: nextX, y: nextY };
        setRunnerOffset({ x: nextX, y: nextY });
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [inputState]);

  const magnitude = Math.hypot(vector.x, vector.y);

  const handleHudLock = () => {
    inputState.triggerAction("lockDoor");
  };

  return (
    <main className={styles.viewport}>
      <div className={styles.yardBackdrop} aria-hidden="true">
        <div className={styles.runnerPad}>
          <span className={styles.runnerCrosshairH} />
          <span className={styles.runnerCrosshairV} />
          <span
            className={styles.runnerDot}
            style={{
              transform: `translate3d(${runnerOffset.x.toFixed(1)}px, ${runnerOffset.y.toFixed(1)}px, 0)`,
            }}
            data-testid="touch-dev-runner"
          />
        </div>
      </div>

      <section
        className={styles.readoutPanel}
        aria-label="Touch input telemetry"
        data-testid="touch-dev-readout"
      >
        <div className={styles.readoutHeader}>
          <span className={styles.readoutTitle}>Touch telemetry</span>
          <span className={styles.readoutMode}>
            {forceVisible ? "Forced" : "Auto"}
          </span>
        </div>

        <dl className={styles.readoutGrid}>
          <div className={styles.readoutCell}>
            <dt>Move X</dt>
            <dd data-testid="readout-x">{formatAxis(vector.x)}</dd>
          </div>
          <div className={styles.readoutCell}>
            <dt>Move Y</dt>
            <dd data-testid="readout-y">{formatAxis(vector.y)}</dd>
          </div>
          <div className={styles.readoutCell}>
            <dt>Speed</dt>
            <dd data-testid="readout-mag">{magnitude.toFixed(2)}</dd>
          </div>
        </dl>

        <div className={styles.actionRow}>
          <span className={styles.actionRowLabel}>Last action</span>
          <span className={styles.actionRowValue} data-testid="readout-last-action">
            {lastAction ? `${lastAction.action} (#${lastAction.count})` : "None"}
          </span>
        </div>
      </section>

      {hudModel ? <Hud model={hudModel} onLock={handleHudLock} tagId="touch-dev" /> : null}

      <TouchControls inputState={inputState} forceVisible={forceVisible} />
    </main>
  );
}
