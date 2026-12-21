import { resolveExplorerTarget } from "@/lib/wallet/cluster";
import { LivePlayClient } from "./LivePlayClient";
import { PlayClient } from "./PlayClient";

interface PlayPageProps {
  params: Promise<{ room: string }>;
  searchParams: Promise<{ mock?: string | string[] }>;
}

/**
 * `/play/lobby` opens a new guest room and `/play/<number>` joins that one. `?mock=1` shows the
 * offline demo yard.
 */
export default async function PlayPage({ params, searchParams }: PlayPageProps) {
  const { room } = await params;
  const explorer = resolveExplorerTarget(process.env);
  if ((await searchParams).mock === "1" || !explorer) return <PlayClient roomId={room} />;
  return (
    <LivePlayClient
      roomId={room}
      explorer={explorer}
      faucetUrl={process.env.NEXT_PUBLIC_FAUCET_URL || undefined}
    />
  );
}
