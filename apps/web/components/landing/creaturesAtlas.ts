import { SPECIES_BY_KEY, type SpeciesKey } from "shared";
import creaturesAtlas from "../../public/creatures/creatures.json";

export interface BeltCreatureEntry {
  readonly key: SpeciesKey;
  readonly name: string;
  readonly basePrice: number;
  readonly baseIncomePerSec: number;
  readonly frameX: number;
  readonly frameY: number;
  readonly frameW: number;
  readonly frameH: number;
  readonly sheetW: number;
  readonly sheetH: number;
  readonly arm: "left" | "right";
  readonly slotIndex: number;
}

const SHEET_W = creaturesAtlas.meta.size.w;
const SHEET_H = creaturesAtlas.meta.size.h;

const LEFT_ARM_KEYS: readonly SpeciesKey[] = ["pebblehog", "cactopus", "bananaut"];
const RIGHT_ARM_KEYS: readonly SpeciesKey[] = ["toastrat", "couchbear", "quackazoid"];

function buildEntry(
  key: SpeciesKey,
  arm: "left" | "right",
  slotIndex: number,
): BeltCreatureEntry {
  const species = SPECIES_BY_KEY[key];
  const frameEntry = creaturesAtlas.frames[key];

  return {
    key,
    name: species.name,
    basePrice: species.basePrice,
    baseIncomePerSec: species.baseIncomePerSec,
    frameX: frameEntry.frame.x,
    frameY: frameEntry.frame.y,
    frameW: frameEntry.frame.w,
    frameH: frameEntry.frame.h,
    sheetW: SHEET_W,
    sheetH: SHEET_H,
    arm,
    slotIndex,
  };
}

export const LEFT_BELT_CREATURES: readonly BeltCreatureEntry[] = LEFT_ARM_KEYS.map(
  (key, index) => buildEntry(key, "left", index),
);

export const RIGHT_BELT_CREATURES: readonly BeltCreatureEntry[] = RIGHT_ARM_KEYS.map(
  (key, index) => buildEntry(key, "right", index),
);

export const CREATURE_SHEET_PATH = `/creatures/${creaturesAtlas.meta.image}`;
