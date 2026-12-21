import {
  MUTATIONS,
  MUTATION_BY_ID,
  MUTATION_BY_KEY,
  RARITIES,
  RARITY_BY_ID,
  RARITY_BY_KEY,
  SPECIES,
  SPECIES_BY_ID,
  type MutationDef,
  type MutationId,
  type MutationKey,
  type RarityDef,
  type RarityId,
  type RarityKey,
  type SpeciesDef,
  type SpeciesId,
  type SpeciesKey,
} from "../../../packages/shared/dist/index.js";

export interface VariantIds {
  readonly speciesId: number;
  readonly rarityId: number;
  readonly mutationId: number;
}

export interface CreatureVariant {
  readonly key: string;
  readonly speciesId: SpeciesId;
  readonly speciesKey: SpeciesKey;
  readonly speciesSlug: string;
  readonly species: SpeciesDef;
  readonly rarityId: RarityId;
  readonly rarityKey: RarityKey;
  readonly rarity: RarityDef;
  readonly mutationId: MutationId;
  readonly mutationKey: MutationKey;
  readonly mutation: MutationDef;
}

/**
 * Converts a canonical shared species key (e.g. "sprinkle_shark") into a
 * URL-safe lowercase kebab-case slug ("sprinkle-shark").
 */
export function speciesKeyToSlug(speciesKey: SpeciesKey): string {
  return speciesKey.toLowerCase().replace(/_/g, "-");
}

const SPECIES_BY_SLUG: ReadonlyMap<string, SpeciesDef> = new Map(
  SPECIES.map((species) => [speciesKeyToSlug(species.key), species]),
);

function assertValidSpeciesId(speciesId: number): SpeciesId {
  if (!Number.isInteger(speciesId) || speciesId < 0 || speciesId >= SPECIES.length) {
    throw new RangeError(
      `Invalid speciesId: ${String(speciesId)}. Expected integer in 0..${SPECIES.length - 1}.`,
    );
  }
  return speciesId as SpeciesId;
}

function assertValidRarityId(rarityId: number): RarityId {
  if (!Number.isInteger(rarityId) || rarityId < 0 || rarityId >= RARITIES.length) {
    throw new RangeError(
      `Invalid rarityId: ${String(rarityId)}. Expected integer in 0..${RARITIES.length - 1}.`,
    );
  }
  return rarityId as RarityId;
}

function assertValidMutationId(mutationId: number): MutationId {
  if (!Number.isInteger(mutationId) || mutationId < 0 || mutationId >= MUTATIONS.length) {
    throw new RangeError(
      `Invalid mutationId: ${String(mutationId)}. Expected integer in 0..${MUTATIONS.length - 1}.`,
    );
  }
  return mutationId as MutationId;
}

function buildVariant(
  speciesId: SpeciesId,
  rarityId: RarityId,
  mutationId: MutationId,
): CreatureVariant {
  const species = SPECIES_BY_ID[speciesId];
  const rarity = RARITY_BY_ID[rarityId];
  const mutation = MUTATION_BY_ID[mutationId];
  const speciesSlug = speciesKeyToSlug(species.key);
  const key = `${speciesSlug}-${rarity.key}-${mutation.key}`;

  return Object.freeze({
    key,
    speciesId,
    speciesKey: species.key,
    speciesSlug,
    species,
    rarityId,
    rarityKey: rarity.key,
    rarity,
    mutationId,
    mutationKey: mutation.key,
    mutation,
  });
}

const VARIANT_TABLE: readonly CreatureVariant[] = (() => {
  const list: CreatureVariant[] = [];
  for (const species of SPECIES) {
    for (const rarity of RARITIES) {
      for (const mutation of MUTATIONS) {
        list.push(buildVariant(species.id, rarity.id, mutation.id));
      }
    }
  }
  return Object.freeze(list);
})();

const VARIANT_BY_KEY: ReadonlyMap<string, CreatureVariant> = new Map(
  VARIANT_TABLE.map((variant) => [variant.key, variant]),
);

const VARIANT_COUNT_PER_SPECIES = RARITIES.length * MUTATIONS.length;
const VARIANT_COUNT_PER_RARITY = MUTATIONS.length;

export const VARIANT_COUNT = VARIANT_TABLE.length;
export const ALL_VARIANTS: readonly CreatureVariant[] = VARIANT_TABLE;

/**
 * Enumerates all 12 species x 4 rarities x 4 mutations (192 variants) in
 * deterministic (speciesId, rarityId, mutationId) order.
 */
export function enumerateVariants(): readonly CreatureVariant[] {
  return ALL_VARIANTS;
}

/**
 * Looks up the canonical variant for the given numeric ids.
 * Throws RangeError if any id is out of range or non-integer.
 */
export function variantFor(ids: VariantIds): CreatureVariant {
  const speciesId = assertValidSpeciesId(ids.speciesId);
  const rarityId = assertValidRarityId(ids.rarityId);
  const mutationId = assertValidMutationId(ids.mutationId);
  const index =
    speciesId * VARIANT_COUNT_PER_SPECIES +
    rarityId * VARIANT_COUNT_PER_RARITY +
    mutationId;
  const variant = VARIANT_TABLE[index];
  if (!variant) {
    throw new RangeError(
      `No variant registered for (${speciesId}, ${rarityId}, ${mutationId}).`,
    );
  }
  return variant;
}

/**
 * Parses a stable variant key (`<species-slug>-<rarity>-<mutation>`) back into
 * its canonical CreatureVariant. Throws on malformed or unknown keys.
 */
export function parseVariantKey(key: string): CreatureVariant {
  if (typeof key !== "string" || key.length === 0) {
    throw new Error(`Invalid variant key: expected non-empty string, got ${String(key)}.`);
  }
  if (key !== key.trim() || key !== key.toLowerCase()) {
    throw new Error(`Invalid variant key "${key}": must be lowercase without whitespace.`);
  }

  const parts = key.split("-");
  if (parts.length < 3 || parts.some((part) => part.length === 0)) {
    throw new Error(
      `Invalid variant key "${key}": expected "<species-slug>-<rarity>-<mutation>".`,
    );
  }

  const mutationPart = parts[parts.length - 1]!;
  const rarityPart = parts[parts.length - 2]!;
  const speciesSlug = parts.slice(0, -2).join("-");

  const species = SPECIES_BY_SLUG.get(speciesSlug);
  if (!species) {
    throw new Error(`Unknown species slug "${speciesSlug}" in variant key "${key}".`);
  }

  const rarity = (RARITY_BY_KEY as Readonly<Record<string, RarityDef | undefined>>)[rarityPart];
  if (!rarity) {
    throw new Error(`Unknown rarity "${rarityPart}" in variant key "${key}".`);
  }

  const mutation = (MUTATION_BY_KEY as Readonly<Record<string, MutationDef | undefined>>)[
    mutationPart
  ];
  if (!mutation) {
    throw new Error(`Unknown mutation "${mutationPart}" in variant key "${key}".`);
  }

  const variant = VARIANT_BY_KEY.get(key);
  if (!variant) {
    throw new Error(`Unregistered variant key "${key}".`);
  }
  return variant;
}
