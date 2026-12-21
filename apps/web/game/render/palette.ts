export interface BaseColorTheme {
  readonly baseIndex: number;
  readonly name: string;
  readonly fillHex: string;
  readonly fill: number;
  readonly rimHex: string;
  readonly rim: number;
  readonly deepHex: string;
  readonly deep: number;
}

/**
 * Six distinct crew colors tuned for clarity over both the cool slate plaza
 * and warm wood base interiors in kenney_topdown_32.png.
 */
export const BASE_PALETTE: readonly BaseColorTheme[] = [
  {
    baseIndex: 0,
    name: "Crimson",
    fillHex: "#D63B48",
    fill: 0xd63b48,
    rimHex: "#FFA8B0",
    rim: 0xffa8b0,
    deepHex: "#541118",
    deep: 0x541118,
  },
  {
    baseIndex: 1,
    name: "Cobalt",
    fillHex: "#2563EB",
    fill: 0x2563eb,
    rimHex: "#93C5FD",
    rim: 0x93c5fd,
    deepHex: "#102866",
    deep: 0x102866,
  },
  {
    baseIndex: 2,
    name: "Emerald",
    fillHex: "#0E9F6E",
    fill: 0x0e9f6e,
    rimHex: "#84E1BC",
    rim: 0x84e1bc,
    deepHex: "#063D2A",
    deep: 0x063d2a,
  },
  {
    baseIndex: 3,
    name: "Amber",
    fillHex: "#D97706",
    fill: 0xd97706,
    rimHex: "#FDE68A",
    rim: 0xfde68a,
    deepHex: "#592D02",
    deep: 0x592d02,
  },
  {
    baseIndex: 4,
    name: "Plum",
    fillHex: "#9333EA",
    fill: 0x9333ea,
    rimHex: "#D8B4FE",
    rim: 0xd8b4fe,
    deepHex: "#3B0E66",
    deep: 0x3b0e66,
  },
  {
    baseIndex: 5,
    name: "Cyan",
    fillHex: "#0891B2",
    fill: 0x0891b2,
    rimHex: "#A5F3FC",
    rim: 0xa5f3fc,
    deepHex: "#073A4A",
    deep: 0x073a4a,
  },
] as const;

export const ARENA_COLORS = {
  canvasVoidHex: "#18212B",
  canvasVoid: 0x18212b,

  // Name tag pill: #F8FAFC on #111827 yields ~16.8:1 contrast (WCAG AAA)
  nameTagBgHex: "#111827",
  nameTagBg: 0x111827,
  nameTagBgAlpha: 0.92,
  nameTagTextHex: "#F8FAFC",
  nameTagBorder: 0x334155,

  // Conveyor belt visual motion accents
  beltChevron: 0xf5c542,
  beltRoller: 0x2a313a,
  beltCapFill: 0x252d37,
  beltCapTrim: 0xf5c542,

  // Base & pedestal details
  inactiveBaseFill: 0x1e293b,
  inactiveBaseAlpha: 0.56,
  kioskFill: 0x1f2937,
  kioskTrim: 0xe2e8f0,
  pedestalCore: 0x1e293b,
  pedestalInsured: 0x38bdf8,
  lockRingTrack: 0x0f172a,
  lockRingFill: 0xf59e0b,
  lockRingUrgent: 0xef4444,

  // Player tokens
  shadow: 0x090d14,
  localRing: 0xf8fafc,
  carryHalo: 0xfacc15,
  stunTint: 0x94a3b8,

  // Minimap HUD
  minimapBg: 0x141d26,
  minimapBgAlpha: 0.92,
  minimapBorder: 0x475569,
  minimapInnerBorder: 0x94a3b8,
  minimapPlaza: 0x4b626b,
  minimapWall: 0x253340,
  minimapBelt: 0xf5c542,
  minimapViewport: 0xf8fafc,
  minimapInactiveBase: 0x334155,
  minimapTextHex: "#E2E8F0",
} as const;

/**
 * Design direction: "night shift at the creature depot".
 * The arena is a freight yard after dark; the belt is the unloading line under
 * sodium lamps; bases are crew lockups; creatures are freight with shipping tags.
 *
 * Rules:
 * - Ink and asphalt carry every surface; sodium is the one warm light (belt,
 *   primary actions, focus). Don't add other accents.
 * - The shipping tag (tag paper + tag ink + stamp) is the signature element:
 *   prices, cash, room codes and results are printed on tags. Nothing else uses
 *   the paper colour.
 * - Crew colours mark ownership only. On asphalt, draw crew marks with
 *   `rimHex` (fills alone fall under 3:1 for Cobalt and Plum).
 * - Flat fills, no gradients or soft drop shadows; light comes from lamp pools
 *   and rarity shaders only.
 */
export const DEPOT_COLORS = {
  /** Night sky / void / page background. Chalk on ink = 14.7:1. */
  inkHex: "#17162B",
  ink: 0x17162b,
  /** Raised panels (HUD, lobby board) on ink. Chalk on panel = 13.2:1. */
  panelHex: "#211F3A",
  panel: 0x211f3a,
  /** Yard floor. */
  asphaltHex: "#26253F",
  asphalt: 0x26253f,
  /** Painted yard lines; decoration only, never text. */
  yardLineHex: "#3A3858",
  yardLine: 0x3a3858,
  /** Primary text on ink/panel/asphalt. */
  chalkHex: "#ECE8F7",
  chalk: 0xece8f7,
  /** Secondary text. 7.4:1 on ink, 6.7:1 on panel. */
  chalkMutedHex: "#A9A4C4",
  chalkMuted: 0xa9a4c4,
  /** The one warm light: belt, primary buttons, focus rings. Ink on sodium = 9.9:1. */
  sodiumHex: "#FFB23F",
  sodium: 0xffb23f,
  /** Shipping tag surface. Only tags use it. */
  tagPaperHex: "#F4E7C8",
  tagPaper: 0xf4e7c8,
  /** Text printed on tags. 13.2:1 on tag paper. */
  tagInkHex: "#2A1E12",
  tagInk: 0x2a1e12,
  /** Red rubber stamp on tags (SOLD, STOLEN, LOCKED). 6.3:1 on tag paper. */
  tagStampHex: "#A3162B",
  tagStamp: 0xa3162b,
  /** Alarm on dark surfaces: being robbed, urgent timers. 5.7:1 on ink. */
  alarmHex: "#FF5468",
  alarm: 0xff5468,
} as const;

/**
 * Typefaces (self-hosted via Fontsource, OFL-1.1). Canvas text needs real
 * family names, so these are literal and loaded by `loadGameFonts()` before
 * Phaser draws any text.
 * - Display: Big Shoulders, a condensed signage face (yard signs, crate
 *   stencils without being a stencil). Numbers, headings, tag prices.
 * - UI: Atkinson Hyperlegible Next, built for legibility at small sizes.
 *   Names, labels, body, buttons.
 */
export const DISPLAY_FONT_FAMILY =
  "'Big Shoulders Variable', 'Arial Narrow', 'Roboto Condensed', sans-serif";

export const RENDER_FONT_FAMILY =
  "'Atkinson Hyperlegible Next Variable', 'Segoe UI', system-ui, -apple-system, sans-serif";

/** Font faces Phaser text uses; `loadGameFonts()` waits for each. */
export const GAME_FONT_FACES = [
  "800 32px 'Big Shoulders Variable'",
  "600 32px 'Big Shoulders Variable'",
  "400 16px 'Atkinson Hyperlegible Next Variable'",
  "700 16px 'Atkinson Hyperlegible Next Variable'",
] as const;

/**
 * Type scale in CSS px (ratio ~1.333 from a 16 px base). Display sizes use
 * Big Shoulders at 600-800; text sizes use Atkinson at 400/700.
 */
export const TYPE_SCALE = {
  caption: 12,
  small: 14,
  body: 16,
  lead: 21,
  title: 28,
  headline: 38,
  display: 50,
  hero: 67,
} as const;

/**
 * Shipping tag geometry (the signature element). A tag is a paper rectangle
 * with one notched end, a punched eyelet in the notch, a short string to what
 * it labels, a stamped value in display type and a barcode strip derived from
 * a real id (creature id or tx signature), never random.
 */
export const TAG_SPEC = {
  cornerRadiusPx: 3,
  notchPx: 10,
  eyeletRadiusPx: 3.5,
  paddingPx: 8,
  barcodeHeightPx: 10,
  /** Tags hang slightly off-axis; keep it subtle and deterministic per id. */
  maxTiltDeg: 4,
} as const;

export function getBaseColorTheme(baseIndex: number): BaseColorTheme {
  const count = BASE_PALETTE.length;
  const normalized = ((Math.trunc(baseIndex) % count) + count) % count;
  return BASE_PALETTE[normalized];
}

function channelToLinear(byte: number): number {
  const s = byte / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
