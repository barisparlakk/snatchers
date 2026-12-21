import { RARITY_BY_ID, type RarityId, type SpeciesId } from "shared";
import { DEPOT_COLORS } from "../render/palette";
import { generateBarcodeFromId } from "./math";

export interface ShippingTagOptions {
  readonly id: string;
  readonly speciesId: SpeciesId;
  readonly rarityId: RarityId;
  readonly price: number;
  readonly compact?: boolean;
}

export type TagKind = "belt" | "pedestal";

export interface TagVisibilityCandidate {
  readonly id: string;
  readonly kind: TagKind;
  readonly x: number;
  readonly z: number;
}

export const PEDESTAL_TAG_PROXIMITY_TILES = 3;
export const NARROW_VIEWPORT_MAX_WIDTH_PX = 480;
export const NARROW_VIEWPORT_MAX_BELT_TAGS = 3;

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Formats creature cash prices without currency symbols ("45", "4,800").
 */
export function formatTagPrice(price: number): string {
  return Math.max(0, Math.round(price)).toLocaleString("en-US");
}

/**
 * Returns the red rubber-stamp label for Rare (1) and above, or null for Common (0).
 */
export function resolveRarityStamp(rarityId: RarityId): string | null {
  if (rarityId < 1) return null;
  if (rarityId === 1) return "RARE";
  if (rarityId === 2) return "EPIC";
  return "LEGEND";
}

/**
 * Pure tag visibility rule:
 * - Belt tags are visible by default; on viewports <= 480 px wide, only the 3 nearest
 *   belt tags to the local player stay visible.
 * - Pedestal tags stay hidden unless the local player is within `pedestalRadiusTiles` (~3 tiles).
 */
export function computeVisibleTagIds(
  candidates: readonly TagVisibilityCandidate[],
  playerScenePos: { readonly x: number; readonly z: number },
  viewportWidthPx: number,
  pedestalRadiusTiles: number = PEDESTAL_TAG_PROXIMITY_TILES,
): Set<string> {
  const visible = new Set<string>();
  const beltWithDist: Array<{ readonly id: string; readonly distSq: number }> = [];
  const radiusSq = pedestalRadiusTiles * pedestalRadiusTiles;

  for (const item of candidates) {
    const dx = item.x - playerScenePos.x;
    const dz = item.z - playerScenePos.z;
    const distSq = dx * dx + dz * dz;

    if (item.kind === "pedestal") {
      if (distSq <= radiusSq) {
        visible.add(item.id);
      }
    } else {
      beltWithDist.push({ id: item.id, distSq });
    }
  }

  if (viewportWidthPx <= NARROW_VIEWPORT_MAX_WIDTH_PX) {
    beltWithDist.sort((a, b) => a.distSq - b.distSq || a.id.localeCompare(b.id));
    const limit = Math.min(NARROW_VIEWPORT_MAX_BELT_TAGS, beltWithDist.length);
    for (let i = 0; i < limit; i += 1) {
      visible.add(beltWithDist[i].id);
    }
  } else {
    for (const item of beltWithDist) {
      visible.add(item.id);
    }
  }

  return visible;
}

/**
 * Builds a compact (~60% scale) screen-space DOM element styled as Snatchers'
 * signature shipping tag: notched paper card (`#F4E7C8`), punched eyelet, hanging string,
 * `Big Shoulders` numeric price with no "$" symbol, red rubber stamp for Rare+, and
 * deterministic SVG barcode.
 */
export function createShippingTagElement(opts: ShippingTagOptions): HTMLDivElement {
  const barcode = generateBarcodeFromId(opts.id);
  const rarity = RARITY_BY_ID[opts.rarityId];
  const tagKind: TagKind = opts.compact || opts.id.startsWith("ped-") ? "pedestal" : "belt";

  const root = document.createElement("div");
  root.className = "depot-tag-root";
  root.dataset.creatureId = opts.id;
  root.dataset.rarity = rarity.key;
  root.dataset.tagKind = tagKind;

  const anchor = document.createElement("div");
  anchor.className = opts.compact ? "depot-tag-wrap depot-tag-wrap--compact" : "depot-tag-wrap";
  root.appendChild(anchor);

  // Hanging shipping tag card with deterministic subtle tilt
  const card = document.createElement("div");
  card.className = "depot-tag-card";
  card.style.setProperty("--tag-tilt", `${barcode.tiltDeg}deg`);

  // Punched eyelet in the notched left end
  const eyelet = document.createElement("span");
  eyelet.className = "depot-tag-eyelet";
  eyelet.setAttribute("aria-hidden", "true");
  card.appendChild(eyelet);

  const body = document.createElement("div");
  body.className = "depot-tag-body";

  const topRow = document.createElement("div");
  topRow.className = "depot-tag-top";

  const priceEl = document.createElement("span");
  priceEl.className = "depot-tag-price";
  priceEl.textContent = formatTagPrice(opts.price);
  topRow.appendChild(priceEl);

  const stampText = resolveRarityStamp(opts.rarityId);
  if (stampText !== null) {
    const stamp = document.createElement("span");
    stamp.className = "depot-tag-stamp";
    stamp.textContent = stampText;
    topRow.appendChild(stamp);
  }

  body.appendChild(topRow);

  // Deterministic inline SVG barcode derived from creature id
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 10");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "depot-tag-barcode");
  svg.setAttribute("aria-hidden", "true");

  for (const bar of barcode.bars) {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(bar.x));
    rect.setAttribute("y", "0");
    rect.setAttribute("width", String(bar.width));
    rect.setAttribute("height", "10");
    rect.setAttribute("fill", DEPOT_COLORS.tagInkHex);
    svg.appendChild(rect);
  }
  body.appendChild(svg);

  card.appendChild(body);
  anchor.appendChild(card);

  // Short string linking the tag down to the creature
  const stringEl = document.createElement("span");
  stringEl.className = "depot-tag-string";
  stringEl.setAttribute("aria-hidden", "true");
  anchor.appendChild(stringEl);

  return root;
}

/**
 * Builds a player name pill DOM label (`chalk` on `panel` with crew `rimHex` dot).
 */
export function createPlayerNamePillElement(
  name: string,
  crewRimHex: string,
  isLocal: boolean,
): HTMLDivElement {
  const el = document.createElement("div");
  el.className = isLocal ? "depot-name-pill depot-name-pill--local" : "depot-name-pill";

  const dot = document.createElement("span");
  dot.className = "depot-name-dot";
  dot.style.backgroundColor = crewRimHex;
  dot.setAttribute("aria-hidden", "true");
  el.appendChild(dot);

  const label = document.createElement("span");
  label.className = "depot-name-text";
  label.textContent = isLocal ? `${name} (You)` : name;
  el.appendChild(label);

  return el;
}

/**
 * Builds a floating locked-doorway countdown badge DOM label.
 */
export function createLockCountdownElement(initialSeconds: number): {
  element: HTMLDivElement;
  update: (remainingMs: number, urgent: boolean) => void;
} {
  const el = document.createElement("div");
  el.className = "depot-lock-badge";

  const tag = document.createElement("span");
  tag.className = "depot-lock-badge-status";
  tag.textContent = "LOCKED";
  el.appendChild(tag);

  const time = document.createElement("span");
  time.className = "depot-lock-badge-time";
  time.textContent = `${Math.max(0, Math.ceil(initialSeconds))}s`;
  el.appendChild(time);

  let lastSec = -1;
  let lastUrgent = false;

  return {
    element: el,
    update(remainingMs: number, urgent: boolean) {
      const sec = Math.max(0, Math.ceil(remainingMs / 1000));
      if (sec !== lastSec) {
        lastSec = sec;
        time.textContent = `${sec}s`;
      }
      if (urgent !== lastUrgent) {
        lastUrgent = urgent;
        el.classList.toggle("depot-lock-badge--urgent", urgent);
      }
    },
  };
}
