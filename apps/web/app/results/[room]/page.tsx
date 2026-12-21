import type { Metadata } from "next";
import { fetchRoundResults, parseRoomId } from "@/components/results/resultsData";
import { ResultsView } from "@/components/results/ResultsView";
import { isSampleRequested, type PageSearchParams } from "@/lib/assets/sampleMode";
import { resolveExplorerTarget } from "@/lib/wallet/cluster";

type Props = {
  params: Promise<{ room: string }>;
  searchParams: Promise<PageSearchParams>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const roomId = parseRoomId((await params).room);
  return { title: roomId ? `Room ${roomId} results | Snatchers` : "Round results | Snatchers" };
}

async function loadResults(roomId: string, sample: boolean) {
  if (sample) {
    const { createSampleResults } = await import("@/components/results/sampleResults");
    return createSampleResults(roomId);
  }
  return fetchRoundResults(roomId);
}

export default async function ResultsPage({ params, searchParams }: Props) {
  const roomId = parseRoomId((await params).room);
  const sample = isSampleRequested(await searchParams);

  return (
    <ResultsView
      roomId={roomId}
      results={roomId === null ? null : await loadResults(roomId, sample)}
      explorer={resolveExplorerTarget(process.env)}
      sample={sample}
    />
  );
}
