import { COLLECTION_METADATA, NFT_PATH, nftHeaders, siteOrigin } from "@/lib/nft/creature";

export function GET(request: Request): Response {
  const origin = siteOrigin(request);
  const image = `${origin}${NFT_PATH}/images/quackazoid-legendary-gold.png`;
  return new Response(
    JSON.stringify({ ...COLLECTION_METADATA, image, external_url: origin }, null, 2),
    { headers: nftHeaders("application/json", 3_600) },
  );
}
