type Props = { params: Promise<{ room: string }> };

export default async function PlayPage({ params }: Props) {
  const { room } = await params;
  return (
    <main>
      <h1>Room {room}</h1>
      <p>Game placeholder.</p>
    </main>
  );
}
