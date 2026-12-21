import type * as Phaser from "phaser";
import {
  DEPOT_COLORS,
  DISPLAY_FONT_FAMILY,
  RENDER_FONT_FAMILY,
  TAG_SPEC,
  TYPE_SCALE,
} from "../render/palette";

export interface ShippingTagOptions {
  /** Real identifier (room id, creature id, tx signature) driving the barcode and tilt. */
  id: string;
  /** Primary value stamped on the tag in display type. */
  value: string;
  /** Optional short label above the value (sentence case, e.g. "Room"). */
  caption?: string;
  /** Optional red rubber stamp printed on the tag (e.g. "Locked", "Results soon"). */
  stamp?: string;
  x: number;
  y: number;
  scale?: number;
  /** Optional minimum unscaled tag width in px. */
  minWidth?: number;
  /** Length of the twine string extending left from the eyelet (default 18, 0 to omit). */
  stringLength?: number;
}

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * Deterministic 32-bit FNV-1a hash of an arbitrary string identifier.
 */
export function hashTagId(id: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

/**
 * Produces a deterministic sequence of barcode bar widths (1, 2, or 3 units)
 * derived solely from `id`. Never uses Math.random().
 */
export function barcodeBars(id: string, count: number): number[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];

  // Mix length and hash into a non-zero xorshift32 state.
  let state = (hashTagId(id) ^ Math.imul(id.length + 1, 0x9e3779b1)) >>> 0;
  if (state === 0) {
    state = 0x6d2b79f5;
  }

  const bars: number[] = [];
  for (let i = 0; i < n; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    // Weighted toward crisp narrow/medium freight barcode bars: 1 (50%), 2 (33%), 3 (17%)
    const bucket = state % 6;
    bars.push(bucket < 3 ? 1 : bucket < 5 ? 2 : 3);
  }
  return bars;
}

/**
 * Deterministic hang tilt in degrees within [-TAG_SPEC.maxTiltDeg, +TAG_SPEC.maxTiltDeg].
 */
export function tagTiltDeg(id: string): number {
  const h = hashTagId(`tilt:${id}`);
  const normalized = (h % 1001) / 1000; // [0, 1]
  const raw = (normalized * 2 - 1) * TAG_SPEC.maxTiltDeg;
  return Math.round(raw * 10) / 10;
}

/**
 * Draws a freight depot shipping tag centered at `(opts.x, opts.y)`.
 * Uses TAG_SPEC geometry: notched left head, punched eyelet with twine string,
 * display-type value, optional caption & red rubber stamp, and deterministic barcode.
 */
export function createShippingTag(
  scene: Phaser.Scene,
  opts: ShippingTagOptions,
): Phaser.GameObjects.Container {
  const scale = opts.scale ?? 1;
  const pad = TAG_SPEC.paddingPx;
  const notch = TAG_SPEC.notchPx;
  const radius = TAG_SPEC.cornerRadiusPx;
  const eyeletRadius = TAG_SPEC.eyeletRadiusPx;
  const barcodeHeight = TAG_SPEC.barcodeHeightPx;
  const stringLength = opts.stringLength ?? 18;

  const container = scene.add.container(opts.x, opts.y);
  const bg = scene.add.graphics();
  container.add(bg);

  const captionText = opts.caption
    ? scene.add
        .text(0, 0, opts.caption, {
          fontFamily: RENDER_FONT_FAMILY,
          fontSize: `${TYPE_SCALE.caption}px`,
          fontStyle: "700",
          color: DEPOT_COLORS.tagInkHex,
        })
        .setOrigin(0, 0)
    : null;

  const valueText = scene.add
    .text(0, 0, opts.value, {
      fontFamily: DISPLAY_FONT_FAMILY,
      fontSize: `${TYPE_SCALE.title}px`,
      fontStyle: "800",
      color: DEPOT_COLORS.tagInkHex,
    })
    .setOrigin(0, 0);

  const stampText = opts.stamp
    ? scene.add
        .text(0, 0, opts.stamp, {
          fontFamily: RENDER_FONT_FAMILY,
          fontSize: `${TYPE_SCALE.caption}px`,
          fontStyle: "700",
          color: DEPOT_COLORS.tagStampHex,
        })
        .setOrigin(0.5, 0.5)
    : null;

  // Measure content to derive compact, proportional tag dimensions.
  const collarWidth = notch + eyeletRadius * 2 + 10; // left notched eyelet zone
  const captionH = captionText ? Math.ceil(captionText.height) : 0;
  const captionGap = captionText ? 2 : 0;
  const valueH = Math.ceil(valueText.height);
  const leftTextW = Math.ceil(Math.max(valueText.width, captionText ? captionText.width : 0));

  const stampPadX = 8;
  const stampPadY = 4;
  const stampBoxW = stampText ? Math.ceil(stampText.width) + stampPadX * 2 : 0;
  const stampBoxH = stampText ? Math.ceil(stampText.height) + stampPadY * 2 : 0;
  const stampGap = stampText ? 14 : 0;

  const contentRowW = leftTextW + stampGap + stampBoxW;
  const contentRowH = Math.max(captionH + captionGap + valueH, stampBoxH);
  const dividerGap = 7;

  const bodyWidth = Math.max(124, contentRowW + pad * 2);
  const rawWidth = collarWidth + bodyWidth;
  const tagWidth = Math.max(rawWidth, opts.minWidth ?? 0);
  const tagHeight = Math.max(
    notch * 2 + 16,
    pad + contentRowH + dividerGap + 1 + 6 + barcodeHeight + pad,
  );

  // Center tag geometry around (0, 0) inside the container.
  const left = -tagWidth / 2;
  const right = tagWidth / 2;
  const top = -tagHeight / 2;
  const bottom = tagHeight / 2;

  // 1. Twine string extending left from the eyelet
  const eyeletX = left + notch + 6;
  const eyeletY = 0;
  if (stringLength > 0) {
    bg.lineStyle(1.75, DEPOT_COLORS.chalkMuted, 0.9);
    bg.beginPath();
    bg.moveTo(eyeletX - eyeletRadius, eyeletY);
    bg.lineTo(left - stringLength, eyeletY - 2);
    bg.strokePath();

    // Small knot loop at the end of the string
    bg.lineStyle(1.5, DEPOT_COLORS.chalkMuted, 0.75);
    bg.strokeCircle(left - stringLength - 2, eyeletY - 2, 2);
  }

  // 2. Tag paper silhouette: notched left head + crisp radius on right corners
  bg.fillStyle(DEPOT_COLORS.tagPaper, 1);
  bg.lineStyle(1.5, DEPOT_COLORS.tagInk, 0.35);
  bg.beginPath();
  bg.moveTo(left + notch, top);
  bg.lineTo(right - radius, top);
  bg.lineTo(right, top + radius);
  bg.lineTo(right, bottom - radius);
  bg.lineTo(right - radius, bottom);
  bg.lineTo(left + notch, bottom);
  bg.lineTo(left, bottom - notch);
  bg.lineTo(left, top + notch);
  bg.closePath();
  bg.fillPath();
  bg.strokePath();

  // 3. Punched eyelet + ink reinforcement ring
  bg.fillStyle(DEPOT_COLORS.ink, 1);
  bg.fillCircle(eyeletX, eyeletY, eyeletRadius);
  bg.lineStyle(2, DEPOT_COLORS.tagInk, 0.75);
  bg.strokeCircle(eyeletX, eyeletY, eyeletRadius + 1.5);

  // 4. Vertical collar crease line separating eyelet end from printed body
  const bodyLeft = left + collarWidth;
  bg.lineStyle(1, DEPOT_COLORS.tagInk, 0.22);
  bg.beginPath();
  bg.moveTo(bodyLeft, top + 6);
  bg.lineTo(bodyLeft, bottom - 6);
  bg.strokePath();

  // 5. Position caption + value
  const textX = bodyLeft + pad;
  const textTop = top + pad;
  if (captionText) {
    captionText.setPosition(textX, textTop);
    container.add(captionText);
  }
  valueText.setPosition(textX, textTop + captionH + captionGap);
  container.add(valueText);

  // 6. Optional red rubber stamp on right side of content row
  if (stampText) {
    const stampCenterX = right - pad - stampBoxW / 2;
    const stampCenterY = textTop + contentRowH / 2;
    const stampGroup = scene.add.container(stampCenterX, stampCenterY);
    const stampFrame = scene.add.graphics();
    stampFrame.lineStyle(1.75, DEPOT_COLORS.tagStamp, 1);
    stampFrame.strokeRect(-stampBoxW / 2, -stampBoxH / 2, stampBoxW, stampBoxH);
    stampGroup.add(stampFrame);
    stampGroup.add(stampText);
    stampGroup.setAngle(-4);
    container.add(stampGroup);
  }

  // 7. Horizontal rule above barcode
  const ruleY = bottom - pad - barcodeHeight - 6;
  const innerLeft = bodyLeft + pad;
  const innerRight = right - pad;
  const innerWidth = Math.max(24, innerRight - innerLeft);

  bg.lineStyle(1, DEPOT_COLORS.tagInk, 0.25);
  bg.beginPath();
  bg.moveTo(innerLeft, ruleY);
  bg.lineTo(innerRight, ruleY);
  bg.strokePath();

  // 8. Deterministic barcode strip derived from opts.id
  const barCount = Math.max(12, Math.min(36, Math.floor(innerWidth / 3.4)));
  const bars = barcodeBars(opts.id, barCount);
  const gapPx = 1.25;
  const rawTotal = bars.reduce((sum, w) => sum + w, 0) + Math.max(0, bars.length - 1) * gapPx;
  const unitScale = rawTotal > 0 ? Math.min(1.4, innerWidth / rawTotal) : 1;
  const drawnTotal = rawTotal * unitScale;

  let cursorX = innerLeft + (innerWidth - drawnTotal) / 2;
  const barcodeTop = bottom - pad - barcodeHeight;
  bg.fillStyle(DEPOT_COLORS.tagInk, 0.92);
  for (let i = 0; i < bars.length; i += 1) {
    const barW = Math.max(1, bars[i] * unitScale);
    bg.fillRect(cursorX, barcodeTop, barW, barcodeHeight);
    cursorX += barW + gapPx * unitScale;
  }

  container.setSize(tagWidth, tagHeight);
  container.setScale(scale);
  container.setAngle(tagTiltDeg(opts.id));

  return container;
}
