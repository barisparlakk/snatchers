"use client";

import { useEffect, useRef } from "react";
import type { LayoutRect } from "./layout";
import { placeTargetPointer, type TutorialTarget, type WorldProjector } from "./targets";
import styles from "./tutorial.module.css";

interface TutorialTargetPointerProps {
  readonly target: TutorialTarget;
  readonly project: WorldProjector;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly obstacles: readonly LayoutRect[];
}

/**
 * Marker on the target, or an arrow towards it. Positioned every animation frame straight
 * on the element, so it stays glued to the arena while the camera follows the player.
 */
export function TutorialTargetPointer(props: TutorialTargetPointerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const arrowRef = useRef<SVGSVGElement | null>(null);
  const propsRef = useRef(props);

  useEffect(() => {
    propsRef.current = props;
  });

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = window.requestAnimationFrame(update);
      const root = rootRef.current;
      const arrow = arrowRef.current;
      if (!root || !arrow) return;

      const { target, project, viewport, obstacles } = propsRef.current;
      const placement = placeTargetPointer(
        project(target.x, target.y),
        viewport.w,
        viewport.h,
        obstacles,
      );
      root.style.visibility = placement ? "visible" : "hidden";
      if (!placement) return;

      const anchorY = placement.mode === "marker" ? "-100%" : "-50%";
      root.dataset.mode = placement.mode;
      root.style.transform = `translate3d(${placement.x}px, ${placement.y}px, 0) translate(-50%, ${anchorY})`;
      arrow.style.transform = `rotate(${placement.angleRad}rad)`;
    };
    update();
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      ref={rootRef}
      className={styles.pointer}
      style={{ visibility: "hidden" }}
      aria-hidden="true"
      data-testid="tutorial-target"
      data-target-kind={props.target.kind}
    >
      <span className={styles.pointerLabel}>{props.target.label}</span>
      <svg ref={arrowRef} className={styles.pointerArrow} viewBox="0 0 20 20" focusable="false">
        <path d="M3 3L18 10L3 17L7 10Z" />
      </svg>
    </div>
  );
}
