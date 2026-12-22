import path from "node:path";
import { createSpriteCache, renderVariantPng } from "services/metadata/renderImage";
import { parseVariantKey, type CreatureVariant } from "services/metadata/variants";
import { nftHeaders } from "@/lib/nft/creature";

const YEAR_SEC = 31_536_000;
const spriteCache = createSpriteCache(
  path.join(process.cwd(), "../../assets/creatures/normalized"),
);

interface Context {
  readonly params: Promise<{ file: string }>;
}

/** The card of one creature variant. All 192 are drawn on demand and cached for good. */
export async function GET(_request: Request, { params }: Context): Promise<Response> {
  const { file } = await params;
  let variant: CreatureVariant;
  try {
    if (!file.endsWith(".png")) throw new Error("Not an image");
    variant = parseVariantKey(file.slice(0, -".png".length));
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const png = renderVariantPng(variant, { spriteCache });
  return new Response(new Uint8Array(png), { headers: nftHeaders("image/png", YEAR_SEC) });
}
