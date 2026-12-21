type Props = { params: Promise<{ room: string }> };

export default async function ResultsPage({ params }: Props) {
  const { room } = await params;
  return (
    <main>
      <h1>Results for room {room}</h1>
      <p>Results placeholder.</p>
    </main>
  );
}
