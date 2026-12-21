"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  DEFAULT_JOYSTICK_DEAD_ZONE_RATIO,
  DEFAULT_JOYSTICK_MAX_RADIUS,
  computeJoystickSample,
  type Point2D,
} from "@/game/input/joystick";
import type { InputState } from "@/game/input/inputState";
import type { GameAction } from "@/game/input/types";
import styles from "./touch.module.css";

export interface TouchControlsProps {
  inputState: InputState;
  enabledActions?: readonly GameAction[];
  forceVisible?: boolean;
}

const DEFAULT_ENABLED_ACTIONS: readonly GameAction[] = ["interact", "tag"];

interface ActionButtonMeta {
  readonly label: string;
  readonly ariaLabel: string;
  readonly primary: boolean;
}

const ACTION_META: Readonly<Record<GameAction, ActionButtonMeta>> = {
  interact: {
    label: "Grab",
    ariaLabel: "Grab or interact",
    primary: true,
  },
  tag: {
    label: "Tag",
    ariaLabel: "Tag carrier",
    primary: false,
  },
  lockDoor: {
    label: "Lock",
    ariaLabel: "Lock base door",
    primary: false,
  },
  buyInsurance: {
    label: "Insure",
    ariaLabel: "Buy pedestal insurance",
    primary: false,
  },
};

interface ActiveStickState {
  /** Stick center relative to the joystick zone element (CSS px). */
  readonly anchor: Point2D;
  /** Clamped knob displacement from anchor (CSS px). */
  readonly knobOffset: Point2D;
  /** True when deflection exceeds dead zone. */
  readonly engaged: boolean;
}

function suppressContextMenu(event: ReactMouseEvent<HTMLElement>): void {
  event.preventDefault();
}

export function TouchControls({
  inputState,
  enabledActions = DEFAULT_ENABLED_ACTIONS,
  forceVisible = false,
}: TouchControlsProps) {
  const [isCoarsePointer, setIsCoarsePointer] = useState(false);
  const [stick, setStick] = useState<ActiveStickState | null>(null);
  const [pressedActions, setPressedActions] = useState<ReadonlySet<GameAction>>(
    () => new Set(),
  );

  const activeStickPointerIdRef = useRef<number | null>(null);
  const stickOriginClientRef = useRef<Point2D | null>(null);
  const stickAnchorLocalRef = useRef<Point2D | null>(null);

  const actionPointersRef = useRef<Map<GameAction, Set<number>>>(new Map());
  const skipNextClickRef = useRef<Set<GameAction>>(new Set());

  const visible = forceVisible || isCoarsePointer;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const mediaQuery = window.matchMedia("(pointer: coarse)");
    setIsCoarsePointer(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setIsCoarsePointer(event.matches);
    };

    mediaQuery.addEventListener("change", handleChange);
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, []);

  const resetStick = useCallback(() => {
    activeStickPointerIdRef.current = null;
    stickOriginClientRef.current = null;
    stickAnchorLocalRef.current = null;
    setStick(null);
    inputState.setAnalogMove(null);
  }, [inputState]);

  useEffect(() => {
    if (!visible) {
      resetStick();
      actionPointersRef.current.clear();
      skipNextClickRef.current.clear();
      setPressedActions(new Set());
      return;
    }

    const handleBlur = () => {
      resetStick();
      actionPointersRef.current.clear();
      setPressedActions(new Set());
    };

    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("blur", handleBlur);
      inputState.setAnalogMove(null);
    };
  }, [visible, inputState, resetStick]);

  const handleZonePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    if (activeStickPointerIdRef.current !== null) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const localAnchor: Point2D = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };

    activeStickPointerIdRef.current = event.pointerId;
    stickOriginClientRef.current = { x: event.clientX, y: event.clientY };
    stickAnchorLocalRef.current = localAnchor;

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not support capture
    }

    setStick({
      anchor: localAnchor,
      knobOffset: { x: 0, y: 0 },
      engaged: false,
    });
    inputState.setAnalogMove(null);
  };

  const handleZonePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== activeStickPointerIdRef.current) {
      return;
    }
    const origin = stickOriginClientRef.current;
    const anchor = stickAnchorLocalRef.current;
    if (!origin || !anchor) {
      return;
    }

    const sample = computeJoystickSample(
      origin,
      { x: event.clientX, y: event.clientY },
      {
        maxRadius: DEFAULT_JOYSTICK_MAX_RADIUS,
        deadZoneRatio: DEFAULT_JOYSTICK_DEAD_ZONE_RATIO,
      },
    );

    inputState.setAnalogMove(sample.active ? sample.vector : null);
    setStick({
      anchor,
      knobOffset: sample.knobOffset,
      engaged: sample.active,
    });
  };

  const handleZonePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== activeStickPointerIdRef.current) {
      return;
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if capture already released
      }
    }
    resetStick();
  };

  const syncPressedActions = () => {
    const next = new Set<GameAction>();
    for (const [action, pointers] of actionPointersRef.current.entries()) {
      if (pointers.size > 0) {
        next.add(action);
      }
    }
    setPressedActions(next);
  };

  const handleActionPointerDown = (
    action: GameAction,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }

    let pointers = actionPointersRef.current.get(action);
    if (!pointers) {
      pointers = new Set<number>();
      actionPointersRef.current.set(action, pointers);
    }
    pointers.add(event.pointerId);
    skipNextClickRef.current.add(action);

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not support capture
    }

    syncPressedActions();
    inputState.triggerAction(action);
  };

  const handleActionPointerEnd = (
    action: GameAction,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    const pointers = actionPointersRef.current.get(action);
    if (pointers) {
      pointers.delete(event.pointerId);
      syncPressedActions();
    }
    // A cancelled press never produces a click, so the next keyboard activation must not be swallowed.
    if (event.type === "pointercancel") {
      skipNextClickRef.current.delete(action);
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if capture already released
      }
    }
  };

  const handleActionClick = (action: GameAction) => {
    if (skipNextClickRef.current.has(action)) {
      skipNextClickRef.current.delete(action);
      return;
    }
    inputState.triggerAction(action);
  };

  if (!visible) {
    return null;
  }

  const actions: GameAction[] = [];
  for (const action of enabledActions) {
    if (!actions.includes(action)) {
      actions.push(action);
    }
  }

  return (
    <div
      className={styles.overlay}
      aria-label="Touch controls"
      data-testid="touch-controls"
    >
      <div
        className={styles.joystickZone}
        onPointerDown={handleZonePointerDown}
        onPointerMove={handleZonePointerMove}
        onPointerUp={handleZonePointerEnd}
        onPointerCancel={handleZonePointerEnd}
        onLostPointerCapture={handleZonePointerEnd}
        onContextMenu={suppressContextMenu}
        role="application"
        aria-label="Movement joystick area"
        data-testid="touch-joystick-zone"
        data-active={stick ? "true" : "false"}
      >
        {stick === null ? (
          <div className={styles.restingReticle} aria-hidden="true">
            <span className={styles.restingDot} />
          </div>
        ) : (
          <div
            className={
              stick.engaged
                ? `${styles.stickBase} ${styles.stickBaseEngaged}`
                : styles.stickBase
            }
            style={{
              left: `${stick.anchor.x}px`,
              top: `${stick.anchor.y}px`,
            }}
            aria-hidden="true"
            data-testid="touch-joystick-ring"
          >
            <span className={styles.stickDeadZone} />
            <span className={`${styles.stickTick} ${styles.stickTickN}`} />
            <span className={`${styles.stickTick} ${styles.stickTickS}`} />
            <span className={`${styles.stickTick} ${styles.stickTickE}`} />
            <span className={`${styles.stickTick} ${styles.stickTickW}`} />
            <div
              className={
                stick.engaged
                  ? `${styles.stickKnob} ${styles.stickKnobEngaged}`
                  : styles.stickKnob
              }
              style={{
                transform: `translate3d(${stick.knobOffset.x.toFixed(1)}px, ${stick.knobOffset.y.toFixed(1)}px, 0)`,
              }}
              data-testid="touch-joystick-knob"
            >
              <span className={styles.stickKnobCore} />
            </div>
          </div>
        )}
      </div>

      {actions.length > 0 ? (
        <div
          className={styles.actionCluster}
          role="group"
          aria-label="Action controls"
          data-testid="touch-action-cluster"
        >
          {actions.map((action) => {
            const meta = ACTION_META[action];
            const isPressed = pressedActions.has(action);
            const buttonClasses = [
              styles.actionButton,
              meta.primary ? styles.actionPrimary : styles.actionSecondary,
              isPressed ? styles.actionPressed : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <button
                key={action}
                type="button"
                className={buttonClasses}
                aria-label={meta.ariaLabel}
                data-action={action}
                data-pressed={isPressed ? "true" : "false"}
                data-testid={`touch-action-${action}`}
                onPointerDown={(event) => handleActionPointerDown(action, event)}
                onPointerUp={(event) => handleActionPointerEnd(action, event)}
                onPointerCancel={(event) => handleActionPointerEnd(action, event)}
                onLostPointerCapture={(event) => handleActionPointerEnd(action, event)}
                onClick={() => handleActionClick(action)}
                onContextMenu={suppressContextMenu}
              >
                <span className={styles.actionInnerRing} aria-hidden="true" />
                <span className={styles.actionLabel}>{meta.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
