import { PlayClient } from "./PlayClient";

interface PlayPageProps {
  params: Promise<{ room: string }>;
}

export default async function PlayPage({ params }: PlayPageProps) {
  const { room } = await params;
  return <PlayClient roomId={room} />;
}
