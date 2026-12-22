import { Connection } from "@solana/web3.js";
import { creatureIdFromFile, creatureMetadata, nftHeaders, siteOrigin } from "@/lib/nft/creature";
import { resolveExplorerTarget } from "@/lib/wallet/cluster";

interface Context {
  readonly params: Promise<{ file: string }>;
}

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const id = creatureIdFromFile((await params).file);
  const target = resolveExplorerTarget(process.env);
  if (id === null || !target) return new Response("Not found", { status: 404 });
  try {
    const metadata = await creatureMetadata(
      new Connection(target.rpcUrl, "confirmed"),
      id,
      siteOrigin(request),
    );
    // A wallet can ask right after the mint, so a miss must not be cached.
    if (!metadata) return new Response("Not found", { status: 404 });
    return new Response(JSON.stringify(metadata, null, 2), {
      headers: nftHeaders("application/json", 3_600),
    });
  } catch (error) {
    console.error("[nft]", error);
    return new Response("Solana can't be reached right now", { status: 503 });
  }
}
