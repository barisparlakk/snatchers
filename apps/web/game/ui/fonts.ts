import { GAME_FONT_FACES } from "../render/palette";

const FONT_LOAD_TIMEOUT_MS = 2500;

let pending: Promise<void> | null = null;

/**
 * Resolves once the display and UI faces are ready, so Phaser canvas text is
 * rasterized with the real fonts (canvas text never re-renders on its own when
 * a webfont arrives). Never rejects: after a timeout the fallbacks are used.
 */
export function loadGameFonts(): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) {
    return Promise.resolve();
  }
  pending ??= Promise.race([
    Promise.all(GAME_FONT_FACES.map((face) => document.fonts.load(face))).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, FONT_LOAD_TIMEOUT_MS)),
  ]).catch(() => undefined);
  return pending;
}
