import { parseVariantKey, type CreatureVariant } from "./variants.ts";

export type U64Input = bigint | string;

export const MAX_U64 = (1n << 64n) - 1n;
export const DEFAULT_METADATA_BASE_URL = "https://snatchers.gg/metadata";

const CANONICAL_UNSIGNED_INT_RE = /^(0|[1-9][0-9]*)$/;

/**
 * Validates and normalizes an unsigned 64-bit integer from bigint or canonical
 * decimal string. Explicitly rejects JS numbers to prevent precision loss above 2^53.
 */
export function parseU64(value: U64Input, fieldName = "u64"): bigint {
  if (typeof value === "bigint") {
    if (value < 0n || value > MAX_U64) {
      throw new RangeError(
        `Invalid ${fieldName}: ${value.toString(10)} is outside u64 range 0..${MAX_U64.toString(10)}.`,
      );
    }
    return value;
  }

  if (typeof value === "string") {
    if (!CANONICAL_UNSIGNED_INT_RE.test(value)) {
      throw new RangeError(
        `Invalid ${fieldName}: "${value}" must be a canonical base-10 unsigned integer string.`,
      );
    }
    const parsed = BigInt(value);
    if (parsed < 0n || parsed > MAX_U64) {
      throw new RangeError(
        `Invalid ${fieldName}: ${value} is outside u64 range 0..${MAX_U64.toString(10)}.`,
      );
    }
    return parsed;
  }

  throw new TypeError(
    `Invalid ${fieldName}: expected bigint or decimal string (never number), got ${typeof value}.`,
  );
}

export function formatU64(value: U64Input, fieldName = "u64"): string {
  return parseU64(value, fieldName).toString(10);
}

/**
 * Normalizes an HTTP(S) base URL by validating its protocol and stripping
 * trailing slashes.
 */
export function normalizeBaseUrl(baseUrl: string): string {
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) {
    throw new Error("Base URL must be a non-empty string.");
  }
  const trimmed = baseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid base URL "${baseUrl}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid base URL "${baseUrl}": protocol must be http: or https:.`,
    );
  }
  return trimmed.replace(/\/+$/, "");
}

export function resolveMetadataBaseUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const configured = env.METADATA_BASE_URL?.trim();
  if (configured && configured.length > 0) {
    return normalizeBaseUrl(configured);
  }
  return DEFAULT_METADATA_BASE_URL;
}

/**
 * Returns the deterministic storage path for a variant PNG image:
 * `images/<species-slug>-<rarity>-<mutation>.png`.
 */
export function variantImagePath(variantOrKey: CreatureVariant | string): string {
  const variant =
    typeof variantOrKey === "string"
      ? parseVariantKey(variantOrKey)
      : parseVariantKey(variantOrKey.key);
  return `images/${variant.key}.png`;
}

/**
 * Returns the deterministic storage path for a creature metadata JSON file:
 * `creatures/<creatureId>.json`.
 */
export function creatureMetadataPath(creatureId: U64Input): string {
  return `creatures/${formatU64(creatureId, "creatureId")}.json`;
}

/**
 * Builds the full deterministic image URI for a creature variant.
 */
export function variantImageUri(
  variantOrKey: CreatureVariant | string,
  baseUrl: string = DEFAULT_METADATA_BASE_URL,
): string {
  return `${normalizeBaseUrl(baseUrl)}/${variantImagePath(variantOrKey)}`;
}

/**
 * Builds the full deterministic metadata JSON URI for a cashed-out creature id.
 */
export function creatureMetadataUri(
  creatureId: U64Input,
  baseUrl: string = DEFAULT_METADATA_BASE_URL,
): string {
  return `${normalizeBaseUrl(baseUrl)}/${creatureMetadataPath(creatureId)}`;
}
