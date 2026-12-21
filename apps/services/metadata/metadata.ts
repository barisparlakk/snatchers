import { calcCreatureIncomeMilliPerSec } from "../../../packages/shared/dist/index.js";
import {
  DEFAULT_METADATA_BASE_URL,
  formatU64,
  normalizeBaseUrl,
  variantImageUri,
  type U64Input,
} from "./uri.ts";
import { variantFor, type CreatureVariant, type VariantIds } from "./variants.ts";

export const DEFAULT_EXTERNAL_BASE_URL = "https://snatchers.gg";

export interface CreatureProvenance {
  readonly creatureId?: U64Input;
  readonly roomId?: U64Input;
  readonly timesStolen?: number;
  readonly originalBuyer?: string;
}

export interface BuildCreatureMetadataOptions {
  readonly variant: CreatureVariant | VariantIds;
  readonly baseUrl?: string;
  readonly externalUrl?: string;
  readonly provenance?: CreatureProvenance;
}

export interface MetaplexAttribute {
  readonly trait_type: string;
  readonly value: string | number;
}

export interface MetaplexPropertyFile {
  readonly uri: string;
  readonly type: "image/png";
}

export interface CreatureMetadataJson {
  readonly name: string;
  readonly description: string;
  readonly image: string;
  readonly external_url: string;
  readonly attributes: readonly MetaplexAttribute[];
  readonly properties: {
    readonly files: readonly MetaplexPropertyFile[];
    readonly category: "image";
  };
}

function isCreatureVariant(value: CreatureVariant | VariantIds): value is CreatureVariant {
  return "key" in value && typeof value.key === "string";
}

function formatMilliCash(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const frac = milli % 1000;
  if (frac === 0) {
    return String(whole);
  }
  return `${whole}.${String(frac).padStart(3, "0").replace(/0+$/, "")}`;
}

function resolveVariant(input: CreatureVariant | VariantIds): CreatureVariant {
  if (isCreatureVariant(input)) {
    return variantFor({
      speciesId: input.speciesId,
      rarityId: input.rarityId,
      mutationId: input.mutationId,
    });
  }
  return variantFor(input);
}

function buildCreatureName(variant: CreatureVariant, creatureIdStr?: string): string {
  const mutationPrefix = variant.mutationId === 0 ? "" : `${variant.mutation.name} `;
  const baseName = `${mutationPrefix}${variant.species.name}`;
  return creatureIdStr !== undefined ? `${baseName} #${creatureIdStr}` : baseName;
}

function buildCreatureDescription(variant: CreatureVariant): string {
  const incomeMilli = calcCreatureIncomeMilliPerSec(
    variant.speciesId,
    variant.rarityId,
    variant.mutationId,
  );
  const incomeText = formatMilliCash(incomeMilli);
  const label =
    variant.mutationId === 0
      ? `${variant.rarity.name} ${variant.species.name}`
      : `${variant.rarity.name} ${variant.mutation.name} ${variant.species.name}`;
  const article = /^[aeiou]/i.test(label) ? "An" : "A";
  return `${article} ${label} from Snatchers. Earns ${incomeText} cash/s on a base pedestal.`;
}

function validateTimesStolen(timesStolen: number): number {
  if (!Number.isSafeInteger(timesStolen) || timesStolen < 0) {
    throw new RangeError(
      `Invalid timesStolen: ${String(timesStolen)}. Expected a non-negative integer.`,
    );
  }
  return timesStolen;
}

function validateOriginalBuyer(originalBuyer: string): string {
  if (typeof originalBuyer !== "string" || originalBuyer.trim().length === 0) {
    throw new Error("Invalid originalBuyer: must be a non-empty string when provided.");
  }
  return originalBuyer.trim();
}

/**
 * Builds Metaplex Core compatible off-chain JSON metadata for a creature.
 * Optional per-creature provenance fields are omitted whenever unknown and are
 * never invented.
 */
export function buildCreatureMetadata(
  options: BuildCreatureMetadataOptions,
): CreatureMetadataJson {
  const variant = resolveVariant(options.variant);
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_METADATA_BASE_URL);
  const image = variantImageUri(variant, baseUrl);
  const provenance = options.provenance;

  const creatureIdStr =
    provenance?.creatureId !== undefined
      ? formatU64(provenance.creatureId, "creatureId")
      : undefined;
  const roomIdStr =
    provenance?.roomId !== undefined
      ? formatU64(provenance.roomId, "roomId")
      : undefined;
  const timesStolen =
    provenance?.timesStolen !== undefined
      ? validateTimesStolen(provenance.timesStolen)
      : undefined;
  const originalBuyer =
    provenance?.originalBuyer !== undefined
      ? validateOriginalBuyer(provenance.originalBuyer)
      : undefined;

  const externalUrl =
    options.externalUrl !== undefined
      ? normalizeBaseUrl(options.externalUrl)
      : creatureIdStr !== undefined
        ? `${DEFAULT_EXTERNAL_BASE_URL}/creatures/${creatureIdStr}`
        : DEFAULT_EXTERNAL_BASE_URL;

  const attributes: MetaplexAttribute[] = [
    { trait_type: "Species", value: variant.species.name },
    { trait_type: "Rarity", value: variant.rarity.name },
    { trait_type: "Mutation", value: variant.mutation.name },
    { trait_type: "Base Income Per Second", value: variant.species.baseIncomePerSec },
  ];

  if (creatureIdStr !== undefined) {
    attributes.push({ trait_type: "Creature ID", value: creatureIdStr });
  }
  if (roomIdStr !== undefined) {
    attributes.push({ trait_type: "Room ID", value: roomIdStr });
  }
  if (timesStolen !== undefined) {
    attributes.push({ trait_type: "Times Stolen", value: timesStolen });
  }
  if (originalBuyer !== undefined) {
    attributes.push({ trait_type: "Original Buyer", value: originalBuyer });
  }

  return {
    name: buildCreatureName(variant, creatureIdStr),
    description: buildCreatureDescription(variant),
    image,
    external_url: externalUrl,
    attributes,
    properties: {
      files: [
        {
          uri: image,
          type: "image/png",
        },
      ],
      category: "image",
    },
  };
}

/**
 * Deterministically serializes creature metadata JSON with a trailing newline.
 */
export function serializeCreatureMetadata(metadata: CreatureMetadataJson): string {
  return `${JSON.stringify(metadata, null, 2)}\n`;
}
