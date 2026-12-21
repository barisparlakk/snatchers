export interface MotionWindowLike {
  matchMedia?: (query: string) => { matches: boolean };
}

/**
 * Checks whether the user has requested reduced motion.
 * Safe in non-browser / SSR environments (defaults to false).
 */
export function prefersReducedMotion(win?: MotionWindowLike): boolean {
  const target: MotionWindowLike | undefined =
    win ?? (typeof window !== "undefined" ? window : undefined);
  if (!target || typeof target.matchMedia !== "function") {
    return false;
  }
  return Boolean(target.matchMedia("(prefers-reduced-motion: reduce)").matches);
}
