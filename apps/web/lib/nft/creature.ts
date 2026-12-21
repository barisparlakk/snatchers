import type { Connection } from "@solana/web3.js";
import { findCreatureAssetPda } from "sdk";
import { buildCreatureMetadata, type CreatureMetadataJson } from "services/metadata/metadata";
import { parseU64 } from "services/metadata/uri";
import { MUTATIONS, RARITIES, SPECIES } from "shared";
import { decodeAttributes } from "../assets/coreAsset";

/** Folder of the site that `set_collection` points at: `<site>/nft/collection.json`. */
export const NFT_PATH = "/nft";

export const COLLECTION_METADATA = {
  name: "Snatchers",
  description:
    "Creatures carried home in Snatchers, a real-time raiding game on Solana and MagicBlock Ephemeral Rollups. If you carry it home, it's yours.",
};

/** The id in `<id>.json`, or null when the file name isn't one the program writes. */
export function creatureIdFromFile(file: string): bigint | null {
  const id = /^(\d{1,20})\.json$/.exec(file)?.[1];
  if (!id) return null;
  try {
    return parseU64(id);
  } catch {
    return null;
  }
}

const idOf = (list: readonly { id: number; name: string }[], name: string | undefined) =>
  list.find((entry) => entry.name === name)?.id;

/**
 * Builds a creature's metadata from its NFT account, so nothing has to be uploaded when somebody
 * cashes out. Null when no such NFT exists.
 */
export async function creatureMetadata(
  connection: Connection,
  creatureId: bigint,
  siteUrl: string,
): Promise<CreatureMetadataJson | null> {
  const [asset] = findCreatureAssetPda(creatureId);
  const account = await connection.getAccountInfo(asset, "confirmed");
  if (!account) return null;
  const traits = decodeAttributes(account.data);
  const speciesId = idOf(SPECIES, traits.get("Species"));
  const rarityId = idOf(RARITIES, traits.get("Rarity"));
  const mutationId = idOf(MUTATIONS, traits.get("Mutation"));
  if (speciesId === undefined || rarityId === undefined || mutationId === undefined) return null;
  return buildCreatureMetadata({
    variant: { speciesId, rarityId, mutationId },
    baseUrl: `${siteUrl}${NFT_PATH}`,
    externalUrl: siteUrl,
    provenance: {
      creatureId,
      roomId: traits.get("Room ID"),
      timesStolen: Number(traits.get("Times Stolen") ?? 0),
      originalBuyer: traits.get("Original Buyer"),
    },
  });
}

/**
 * The site's public address. A self-hosted Next server reports its own bind address as the request
 * URL, so the configured address comes first, then the host the client asked for.
 */
export function siteOrigin(
  request: Request,
  configured = process.env.NEXT_PUBLIC_SITE_URL,
): string {
  const site = configured?.trim();
  if (site && URL.canParse(site)) return new URL(site).origin;
  const url = new URL(request.url);
  const first = (name: string) => request.headers.get(name)?.split(",")[0]?.trim();
  const host = first("x-forwarded-host") ?? first("host") ?? url.host;
  const forwarded = `${first("x-forwarded-proto") ?? url.protocol.slice(0, -1)}://${host}`;
  return URL.canParse(forwarded) ? new URL(forwarded).origin : url.origin;
}

/** Wallets and explorers read these files from other sites. */
export function nftHeaders(contentType: string, maxAgeSec: number): HeadersInit {
  return {
    "content-type": contentType,
    "cache-control": `public, max-age=${maxAgeSec}, s-maxage=${maxAgeSec}`,
    "access-control-allow-origin": "*",
  };
}
