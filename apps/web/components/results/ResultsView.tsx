import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { formatCash } from "../../game/hud/format";
import { BASE_PALETTE } from "../../game/render/palette";
import { explorerTxUrl, shortAddress, type ExplorerTarget } from "../../lib/wallet/cluster";
import { CreaturePicture } from "../creatures/CreaturePicture";
import { deriveLandingBarcode } from "../landing/barcode";
import { DepotShell } from "../wallet/DepotShell";
import { Notice } from "../wallet/Notice";
import wallet from "../wallet/wallet.module.css";
import { CreatureChoices } from "./CreatureChoices";
import {
  getHighlights,
  type PlayerResult,
  type RoomSummary,
  type RoundResults,
} from "./resultsData";
import styles from "./results.module.css";

interface ResultsViewProps {
  /** `null` when the address doesn't hold a valid room number. */
  readonly roomId: string | null;
  readonly results: RoundResults | null;
  readonly explorer: ExplorerTarget | null;
  readonly sample: boolean;
}

function playerName(player: PlayerResult): string {
  return player.displayName ?? shortAddress(player.playerPubkey);
}

function joinNames(players: readonly PlayerResult[]): string {
  return new Intl.ListFormat("en", { type: "conjunction" }).format(players.map(playerName));
}

function count(value: number, singular: string, plural = `${singular}s`): string {
  return `${value} ${value === 1 ? singular : plural}`;
}

function formatEnd(endedAt: string | null): string | null {
  const date = endedAt ? new Date(endedAt) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  const text = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date);
  return `${text} UTC`;
}

export function ResultsView({ roomId, results, explorer, sample }: ResultsViewProps) {
  if (roomId === null || results === null) {
    return (
      <DepotShell title="Round results" sample={sample}>
        <Notice
          title="That isn't a room number"
          detail="A results link ends with the number of the room, like /results/42."
        >
          <HomeLink />
        </Notice>
      </DepotShell>
    );
  }
  if (results.state !== "ok") {
    return (
      <DepotShell title={`Room ${roomId} results`} sample={sample}>
        <ResultsNotice roomId={roomId} results={results} />
      </DepotShell>
    );
  }

  const { room, players } = results;
  const bots = players.filter((player) => player.isBot).length;
  const ended = formatEnd(room.endedAt);
  return (
    <DepotShell
      title={`${playerName(players[0]!)} wins room ${room.id}`}
      lead={`${count(players.length - bots, "player")} and ${count(bots, "bot")}.${
        ended ? ` Ended ${ended}.` : ""
      }`}
      sample={sample}
    >
      <div className={styles.layout}>
        <Manifest room={room} players={players} />
        <Highlights players={players} />
      </div>
      <CreatureChoices />
      <CommitReceipts signatures={room.commitSignatures} explorer={explorer} />
    </DepotShell>
  );
}

function HomeLink() {
  return (
    <Link href="/" className={wallet.primaryButton}>
      Go to the depot
    </Link>
  );
}

function ResultsNotice({
  roomId,
  results,
}: {
  readonly roomId: string;
  readonly results: Exclude<RoundResults, { state: "ok" }>;
}) {
  switch (results.state) {
    case "unconfigured":
      return (
        <Notice
          title="Results aren't set up here yet"
          detail="This site isn't connected to the results database."
        >
          <HomeLink />
        </Notice>
      );
    case "error":
      return (
        <Notice
          title="The results didn't load"
          detail="The results database didn't answer properly. Reload the page to try again."
        >
          {/* A plain link, because a client navigation could reuse the failed page. */}
          <a href={`/results/${roomId}`} className={wallet.primaryButton}>
            Reload results
          </a>
        </Notice>
      );
    case "not-found":
      return (
        <Notice
          title={`There is no room ${roomId}`}
          detail="Check the number in the link. A new room can take a moment to show up."
        >
          <HomeLink />
        </Notice>
      );
    case "pending": {
      if (results.room.status === "ended" || results.room.status === "settled") {
        return (
          <Notice
            title="The round is over, the count isn't in yet"
            detail="Results are written shortly after the bell. Reload in a few seconds."
          >
            <a href={`/results/${roomId}`} className={wallet.primaryButton}>
              Reload results
            </a>
          </Notice>
        );
      }
      const running = results.room.status === "running";
      return (
        <Notice
          title={running ? "This round is still running" : "This round hasn't started"}
          detail="Results are ready after the closing bell."
        >
          <Link href={`/play/${roomId}`} className={wallet.primaryButton}>
            Go to the room
          </Link>
        </Notice>
      );
    }
  }
}

/** The ranking, printed as one depot manifest. */
function Manifest({
  room,
  players,
}: {
  readonly room: RoomSummary;
  readonly players: readonly PlayerResult[];
}) {
  const barcode = deriveLandingBarcode(`room-${room.id}`, 36);
  return (
    <section className={styles.manifest} aria-labelledby="ranking-heading">
      <span className={styles.manifestEyelet} aria-hidden="true" />
      <div className={styles.manifestHead}>
        <h2 id="ranking-heading" className={styles.manifestTitle}>
          Ranking
        </h2>
        <span>Net worth in round cash</span>
      </div>
      <ol className={styles.ranking}>
        {players.map((player, index) => {
          const crew = player.baseIdx === null ? undefined : BASE_PALETTE[player.baseIdx];
          return (
            <li key={player.playerPubkey} className={styles.rankRow}>
              <span className={styles.place}>{index + 1}</span>
              <span
                className={styles.crew}
                style={
                  crew &&
                  ({ background: crew.fillHex, borderColor: crew.deepHex } satisfies CSSProperties)
                }
                title={crew && `${crew.name} base`}
              />
              <span className={styles.who}>
                <span className={styles.name} title={player.playerPubkey}>
                  {playerName(player)}
                </span>
                {player.isBot && <span className={styles.bot}>Bot</span>}
                <span className={styles.record}>
                  {count(player.steals, "steal")}, robbed {count(player.stolenFrom, "time")}
                </span>
              </span>
              <span className={styles.worth}>{formatCash(player.netWorthMilli)}</span>
            </li>
          );
        })}
      </ol>
      <svg
        className={styles.manifestBarcode}
        viewBox={`0 0 ${barcode.viewBoxWidth} 14`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {barcode.bars.map((bar) => (
          <rect key={bar.x} x={bar.x} width={bar.width} height={14} fill="currentColor" />
        ))}
      </svg>
    </section>
  );
}

function Highlights({ players }: { readonly players: readonly PlayerResult[] }) {
  const { biggestSteal, mostStolenFrom, mvp } = getHighlights(players);
  const mutation = mvp && mvp.creature.mutation.id !== 0 ? `${mvp.creature.mutation.name} ` : "";
  return (
    <section className={styles.highlights} aria-label="Highlights">
      <Highlight title="Biggest steal">
        {biggestSteal.by.length > 0 ? (
          <>
            <p className={styles.figure}>{formatCash(biggestSteal.valueMilli)}</p>
            <p>{joinNames(biggestSteal.by)}</p>
          </>
        ) : (
          <p>Nothing was stolen this round.</p>
        )}
      </Highlight>
      <Highlight title="Most stolen from">
        {mostStolenFrom.players.length > 0 ? (
          <>
            <p className={styles.figure}>{count(mostStolenFrom.count, "time")}</p>
            <p>{joinNames(mostStolenFrom.players)}</p>
          </>
        ) : (
          <p>Nobody was robbed this round.</p>
        )}
      </Highlight>
      <Highlight
        title="MVP creature"
        picture={mvp && <CreaturePicture species={mvp.creature.species} />}
      >
        {mvp ? (
          <>
            <p className={styles.mvpName}>
              {mutation}
              {mvp.creature.species.name}
            </p>
            <p>
              {mvp.creature.rarity.name}, worth {formatCash(mvp.creature.bankValueMilli)} at the
              bank. Kept by {playerName(mvp.player)}.
            </p>
          </>
        ) : (
          <p>No creature was recorded for this round.</p>
        )}
      </Highlight>
    </section>
  );
}

function Highlight({
  title,
  picture,
  children,
}: {
  readonly title: string;
  readonly picture?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className={styles.highlight}>
      <div>
        <h2 className={styles.highlightTitle}>{title}</h2>
        {children}
      </div>
      {picture}
    </div>
  );
}

function CommitReceipts({
  signatures,
  explorer,
}: {
  readonly signatures: readonly string[];
  readonly explorer: ResultsViewProps["explorer"];
}) {
  const receipts = [...new Set(signatures)].flatMap((signature) => {
    const url = explorer && explorerTxUrl(signature, explorer);
    return url ? [{ signature, url }] : [];
  });
  if (receipts.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby="receipts-heading">
      <h2 id="receipts-heading" className={styles.sectionTitle}>
        Written on Solana
      </h2>
      <p className={styles.sectionNote}>
        These transactions saved the round on Solana. Open one to check it yourself.
      </p>
      <ul className={styles.receipts}>
        {receipts.map(({ signature, url }) => (
          <li key={signature}>
            <a href={url} target="_blank" rel="noopener noreferrer" className={wallet.textLink}>
              Transaction {shortAddress(signature)}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
