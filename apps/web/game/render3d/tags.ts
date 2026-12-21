import { RARITY_BY_ID, SPECIES_BY_ID, type RarityId, type SpeciesId } from "shared";
import { DEPOT_COLORS, TAG_SPEC } from "../render/palette";
import { generateBarcodeFromId } from "./math";

export interface ShippingTagOptions {
  readonly id: string;
  readonly speciesId: SpeciesId;
  readonly rarityId: RarityId;
  readonly price: number;
  readonly compact?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Builds a screen-space DOM element styled as Snatchers' signature shipping tag (`TAG_SPEC`):
 * notched paper card (`#F4E7C8`), punched eyelet, hanging string, `Big Shoulders` price in
 * tag ink (`#2A1E12`), optional red rubber stamp (`#A3162B`), and deterministic SVG barcode.
 */
export function createShippingTagElement(opts: ShippingTagOptions): HTMLDivElement {
  const barcode = generateBarcodeFromId(opts.id);
  const species = SPECIES_BY_ID[opts.speciesId];
  const rarity = RARITY_BY_ID[opts.rarityId];

  const root = document.createElement("div");
  root.className = "depot-tag-root";
  root.dataset.creatureId = opts.id;
  root.dataset.rarity = rarity.key;

  const anchor = document.createElement("div");
  anchor.className = opts.compact ? "depot-tag-wrap depot-tag-wrap--compact" : "depot-tag-wrap";
  root.appendChild(anchor);

  // Hanging shipping tag card with deterministic tilt
  const card = document.createElement("div");
  card.className = "depot-tag-card";
  card.style.setProperty("--tag-tilt", `${barcode.tiltDeg}deg`);
  card.style.setProperty("--tag-notch", `${TAG_SPEC.notchPx}px`);
  card.style.setProperty("--tag-radius", `${TAG_SPEC.cornerRadiusPx}px`);
  card.style.setProperty("--tag-eyelet", `${TAG_SPEC.eyeletRadiusPx * 2}px`);
  card.style.setProperty("--tag-barcode-h", `${TAG_SPEC.barcodeHeightPx}px`);

  // Punched eyelet in the notched left end
  const eyelet = document.createElement("span");
  eyelet.className = "depot-tag-eyelet";
  eyelet.setAttribute("aria-hidden", "true");
  card.appendChild(eyelet);

  // Content column
  const body = document.createElement("div");
  body.className = "depot-tag-body";

  const topRow = document.createElement("div");
  topRow.className = "depot-tag-top";

  const priceEl = document.createElement("span");
  priceEl.className = "depot-tag-price";
  priceEl.textContent = `$${opts.price.toLocaleString("en-US")}`;
  topRow.appendChild(priceEl);

  if (opts.rarityId >= 2) {
    const stamp = document.createElement("span");
    stamp.className = "depot-tag-stamp";
    stamp.textContent = opts.rarityId === 3 ? "LEGEND" : "EPIC";
    topRow.appendChild(stamp);
  }

  body.appendChild(topRow);

  if (!opts.compact) {
    const nameEl = document.createElement("div");
    nameEl.className = "depot-tag-species";
    nameEl.textContent = species.name;
    body.appendChild(nameEl);
  }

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
