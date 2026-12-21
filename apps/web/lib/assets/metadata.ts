import {
  MUTATIONS,
  RARITIES,
  SPECIES,
  type MutationDef,
  type RarityDef,
  type SpeciesDef,
} from "shared";

/**
 * Reads the off-chain JSON of a creature. The document comes from a URL stored in an account, so
 * nothing in it is trusted: https only, size and time limits, and only known traits are kept.
 */

export const METADATA_TIMEOUT_MS = 6_000;
export const METADATA_MAX_BYTES = 64 * 1024;
const MAX_NAME_LENGTH = 80;

export interface CreatureMetadata {
  readonly name: string | null;
  readonly imageUrl: string | null;
  readonly species: SpeciesDef | null;
  readonly rarity: RarityDef | null;
  readonly mutation: MutationDef | null;
}

export type MetadataFetch = (input: string, init?: RequestInit) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns the normalized URL if it is absolute https without credentials, otherwise `null`. */
export function toHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Removes control and bidirectional override characters, collapses spaces and limits length. */
export function cleanLabel(value: unknown, maxLength = MAX_NAME_LENGTH): string | null {
  if (typeof value !== "string") return null;
  const text = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const characters = [...text];
  return characters.length > maxLength ? `${characters.slice(0, maxLength - 1).join("")}…` : text;
}

function findByName<T extends { readonly name: string }>(
  list: readonly T[],
  value: unknown,
): T | null {
  if (typeof value !== "string") return null;
  const wanted = value.trim().toLowerCase();
  return list.find((entry) => entry.name.toLowerCase() === wanted) ?? null;
}

export function parseCreatureMetadata(payload: unknown): CreatureMetadata | null {
  if (!isRecord(payload)) return null;

  const traits = new Map<string, unknown>();
  if (Array.isArray(payload.attributes)) {
    for (const entry of payload.attributes) {
      if (isRecord(entry) && typeof entry.trait_type === "string") {
        traits.set(entry.trait_type.trim().toLowerCase(), entry.value);
      }
    }
  }

  return {
    name: cleanLabel(payload.name),
    imageUrl: toHttpsUrl(payload.image),
    species: findByName<SpeciesDef>(SPECIES, traits.get("species")),
    rarity: findByName<RarityDef>(RARITIES, traits.get("rarity")),
    mutation: findByName<MutationDef>(MUTATIONS, traits.get("mutation")),
  };
}

async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new Error("Metadata is too large");
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new Error("Metadata is too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Fetches and parses creature metadata. Returns `null` when it can't be read for any reason. */
export async function fetchCreatureMetadata(
  uri: string,
  options: { fetchImpl?: MetadataFetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<CreatureMetadata | null> {
  const url = toHttpsUrl(uri);
  if (!url) return null;

  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(options.timeoutMs ?? METADATA_TIMEOUT_MS),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
    });
    // `response.url` is empty for synthetic responses; a redirect must still end on https.
    if (!response.ok || (response.url && !toHttpsUrl(response.url))) return null;
    const text = await readLimited(response, options.maxBytes ?? METADATA_MAX_BYTES);
    return parseCreatureMetadata(JSON.parse(text));
  } catch {
    return null;
  }
}
