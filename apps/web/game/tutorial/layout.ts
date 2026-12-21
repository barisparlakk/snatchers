import { WORLD_HEIGHT_PX, WORLD_WIDTH_PX } from "shared";
import { computeMinimapLayout } from "../hud/minimapMath";

export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * - `wide`: control, text and Skip side by side, with a title.
 * - `slim`: the same row without the title, for short landscape phones.
 * - `stacked`: control and Skip on top, text below, for narrow gaps.
 */
export type TutorialCardArrangement = "wide" | "slim" | "stacked";

export interface TutorialCardLayout {
  /** Reserved slot. The card may be shorter, and narrower once it is compact. */
  readonly rect: LayoutRect;
  readonly arrangement: TutorialCardArrangement;
  readonly showDetail: boolean;
}

export interface HudRegion {
  readonly id: string;
  readonly rect: LayoutRect;
  /** False for areas with nothing drawn on them, which the target arrow may cross. */
  readonly drawn: boolean;
}

/** Touching edges do not count as overlapping. */
export function rectsOverlap(a: LayoutRect, b: LayoutRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** Breakpoint where hud.module.css and touch.module.css switch to the phone layout. */
const PHONE_MAX_WIDTH = 640;
const SHORT_MAX_HEIGHT = 480;

/** The movement zone starts at 40% of the height (touch.module.css). */
const JOYSTICK_TOP_RATIO = 0.4;

/** Right edge of the cash tag and of the toasts under it, at more than 640px wide. */
const CASH_TAG_RIGHT = 190;
const TOASTS_RIGHT = 288;
const TIMER_BOTTOM = 82;

function getStandingsLeft(viewportWidth: number): number {
  return viewportWidth <= 899 ? viewportWidth - 210 : viewportWidth - 230;
}

/** Slot for the tutorial card between the HUD, minimap, toasts and touch controls. */
export function computeTutorialCardLayout(
  viewportWidth: number,
  viewportHeight: number,
  compact: boolean,
): TutorialCardLayout {
  if (viewportWidth <= PHONE_MAX_WIDTH) {
    const minimap = computeMinimapLayout(
      viewportWidth,
      viewportHeight,
      WORLD_WIDTH_PX,
      WORLD_HEIGHT_PX,
    );
    const top = 152;
    return {
      rect: {
        x: 10,
        y: top,
        w: Math.min(260, minimap.x - 8 - 10),
        h: compact ? 54 : 112,
      },
      arrangement: "stacked",
      showDetail: !compact,
    };
  }

  const right = getStandingsLeft(viewportWidth) - 6;

  if (viewportHeight <= SHORT_MAX_HEIGHT) {
    // The smallest phones only have room beside the cash tag, over the toast corner.
    const roomy = right - TOASTS_RIGHT >= 300;
    const left = roomy ? TOASTS_RIGHT + 6 : CASH_TAG_RIGHT + 6;
    const width = Math.min(compact ? 280 : 340, right - left);
    return {
      rect: {
        x: Math.round((left + right - width) / 2),
        y: TIMER_BOTTOM + 5,
        w: width,
        h: compact ? 54 : 66,
      },
      arrangement: "slim",
      showDetail: roomy && !compact,
    };
  }

  const left = TOASTS_RIGHT + 8;
  const width = Math.min(compact ? 300 : 428, right - left);
  const centered = (viewportWidth - width) / 2;
  const stacked = !compact && width < 340;
  return {
    rect: {
      x: Math.round(Math.max(left, Math.min(right - width, centered))),
      y: TIMER_BOTTOM + 12,
      w: width,
      h: compact ? 58 : stacked ? 150 : 122,
    },
    arrangement: stacked ? "stacked" : "wide",
    showDetail: !compact,
  };
}

/**
 * Where the HUD, minimap and touch controls sit, measured in the browser at the default
 * state of each panel, tilt included. Toasts are taken at their fullest.
 */
export function computeHudRegions(
  viewportWidth: number,
  viewportHeight: number,
  touchEnabled: boolean,
): readonly HudRegion[] {
  const regions: HudRegion[] = [];
  const add = (id: string, x: number, y: number, w: number, h: number, drawn = true) => {
    regions.push({ id, rect: { x, y, w, h }, drawn });
  };

  const phone = viewportWidth <= PHONE_MAX_WIDTH;
  const minimap = computeMinimapLayout(
    viewportWidth,
    viewportHeight,
    WORLD_WIDTH_PX,
    WORLD_HEIGHT_PX,
  );
  // Phones get a 44px collapse bar on top of the map.
  const minimapFrame = phone ? 46 : 2;
  add(
    "minimap",
    minimap.x - 2,
    minimap.y,
    viewportWidth - minimap.x + 2,
    minimap.height + minimapFrame,
  );

  if (phone) {
    const standingsWidth =
      viewportWidth <= 559 ? Math.min(128, Math.max(98, viewportWidth * 0.32 + 2)) : 158;
    const standingsRight = viewportWidth <= 559 ? 10 : 12;
    const standingsTop = viewportWidth <= 559 ? 148 : 172;
    add("cash-tag", 0, 10, 142, 80);
    add("toasts", 10, 99, 220, 50);
    add("round-timer", 150, 10, 86, 54);
    add(
      "standings",
      viewportWidth - standingsRight - standingsWidth,
      standingsTop,
      standingsWidth,
      46,
    );
    add("pedestals", 10, viewportHeight - 67, 172, 57);
    add("door-lock", viewportWidth - 136, viewportHeight - 54, 126, 44);
  } else {
    const standingsLeft = getStandingsLeft(viewportWidth);
    const standingsTop = viewportWidth <= 899 ? 130 : 160;
    add("cash-tag", 0, 16, 188, 102);
    add("toasts", 16, 131, TOASTS_RIGHT - 16, 143);
    add("round-timer", viewportWidth / 2 - 62, 16, 124, TIMER_BOTTOM - 16);
    add(
      "standings",
      standingsLeft,
      standingsTop,
      viewportWidth - standingsLeft,
      Math.min(250, viewportHeight - standingsTop),
    );
    add("pedestals", 16, viewportHeight - 85, 224, 69);
    add("door-lock", viewportWidth / 2 - 82, viewportHeight - 60, 164, 44);
  }

  if (touchEnabled) {
    const joystickTop = viewportHeight * JOYSTICK_TOP_RATIO;
    const clearance = phone ? 76 : 92;
    const actionsRight = phone ? 12 : 16;
    add(
      "joystick-zone",
      0,
      joystickTop,
      Math.min(460, viewportWidth * 0.45),
      viewportHeight - joystickTop - clearance,
      false,
    );
    add("joystick-rest", 14, viewportHeight - clearance - 104, 94, 92);
    add("touch-buttons", viewportWidth - actionsRight - 76, viewportHeight - 236, 76, 148);
  }

  // The camera keeps the player and whatever they carry in the middle of the screen.
  add(
    "player",
    viewportWidth / 2 - 60,
    viewportHeight * 0.4,
    120,
    viewportHeight * 0.2,
    false,
  );

  return regions;
}
