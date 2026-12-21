import type { Metadata } from "next";
import { MyCreaturesClient } from "@/components/creatures/MyCreaturesClient";
import { isSampleRequested, type PageSearchParams } from "@/lib/assets/sampleMode";
import { resolveChainConfig } from "@/lib/wallet/cluster";

export const metadata: Metadata = { title: "My creatures | Snatchers" };

type Props = { searchParams: Promise<PageSearchParams> };

export default async function MePage({ searchParams }: Props) {
  return (
    <MyCreaturesClient
      chain={resolveChainConfig(process.env)}
      sample={isSampleRequested(await searchParams)}
    />
  );
}
