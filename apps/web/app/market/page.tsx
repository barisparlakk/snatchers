import type { Metadata } from "next";
import { MarketClient } from "@/components/market/MarketClient";
import { isSampleRequested, type PageSearchParams } from "@/lib/assets/sampleMode";
import { resolveChainConfig } from "@/lib/wallet/cluster";

export const metadata: Metadata = { title: "Market | Snatchers" };

type Props = { searchParams: Promise<PageSearchParams> };

export default async function MarketPage({ searchParams }: Props) {
  return (
    <MarketClient
      chain={resolveChainConfig(process.env)}
      sample={isSampleRequested(await searchParams)}
    />
  );
}
