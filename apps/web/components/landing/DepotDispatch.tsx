import Link from "next/link";
import { formatCash } from "../../game/hud/format";
import { getPlayTarget, getRoomPlayTarget } from "./playTarget";
import {
  formatPlayerLabel,
  type LandingDepotData,
} from "./supabaseData";
import styles from "./landing.module.css";

const CREW_RIM_HEX = [
  "#FFA8B0",
  "#93C5FD",
  "#84E1BC",
  "#FDE68A",
  "#D8B4FE",
  "#A5F3FC",
] as const;

export function DepotDispatch({ data }: { readonly data: LandingDepotData }) {
  const playHref = getPlayTarget();
  const hasRooms = data.rooms.state === "ok" && data.rooms.items.length > 0;
  const hasLeaders = data.leaderboard.state === "ok" && data.leaderboard.items.length > 0;

  return (
    <section className={styles.section} aria-labelledby="depot-dispatch-heading">
      <div className={styles.sectionHead}>
        <h2 id="depot-dispatch-heading" className={styles.sectionTitle}>
          Depot dispatch
        </h2>
        <p className={styles.sectionNote}>
          Rooms you can join now, and the best human players of the last 24 hours.
        </p>
      </div>

      <div className={styles.dispatchGrid}>
        <div className={styles.boardPanel}>
          <div className={styles.boardHeader}>
            <h3 className={styles.boardTitle}>Open rooms</h3>
            {hasRooms && (
              <span className={styles.boardCount}>{data.rooms.items.length} live</span>
            )}
          </div>

          {hasRooms ? (
            <ul className={styles.roomList}>
              {data.rooms.items.map((room) => {
                const occupied = room.humans + room.bots;
                return (
                  <li key={room.id} className={styles.roomRow}>
                    <div className={styles.roomInfo}>
                      <span className={styles.roomCode}>Room #{room.id}</span>
                      <span
                        className={
                          room.status === "running"
                            ? `${styles.roomStatus} ${styles.roomStatusRunning}`
                            : styles.roomStatus
                        }
                      >
                        {room.status === "running" ? "In round" : "Lobby"}
                      </span>
                    </div>

                    <div className={styles.roomMeta}>
                      <span className={styles.roomSeats}>
                        {occupied}/{room.maxPlayers} seats
                      </span>
                      <span className={styles.roomBreakdown}>
                        {room.humans} {room.humans === 1 ? "human" : "humans"}, {room.bots}{" "}
                        {room.bots === 1 ? "bot" : "bots"}
                      </span>
                    </div>

                    <Link
                      href={getRoomPlayTarget(room.id)}
                      className={styles.joinRoomLink}
                    >
                      Join
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className={styles.emptyBay}>
              <p className={styles.emptyHeadline}>
                {data.rooms.state === "error"
                  ? "Can't see open rooms right now."
                  : "No rooms open. Start one."}
              </p>
              <p className={styles.emptyDetail}>
                {data.rooms.state === "error"
                  ? "The room list didn't load. You can still start your own."
                  : "Open the yard and be the first one in."}
              </p>
              <Link href={playHref} className={styles.emptyAction}>
                Play as guest
              </Link>
            </div>
          )}
        </div>

        <div className={styles.boardPanel}>
          <div className={styles.boardHeader}>
            <h3 className={styles.boardTitle}>Today&apos;s top snatchers</h3>
            {hasLeaders && (
              <span className={styles.boardCount}>Last 24h</span>
            )}
          </div>

          {hasLeaders ? (
            <ol className={styles.leaderList}>
              {data.leaderboard.items.map((entry, index) => {
                const rim = CREW_RIM_HEX[index % CREW_RIM_HEX.length];
                return (
                  <li
                    key={entry.playerPubkey}
                    className={styles.leaderRow}
                    style={{ borderLeftColor: rim }}
                  >
                    <span className={styles.leaderRank}>#{entry.rank}</span>
                    <div className={styles.leaderIdentity}>
                      <span className={styles.leaderName}>{formatPlayerLabel(entry)}</span>
                      <span className={styles.leaderSub}>
                        {entry.totalSteals} {entry.totalSteals === 1 ? "steal" : "steals"},{" "}
                        {entry.wins} {entry.wins === 1 ? "win" : "wins"}
                      </span>
                    </div>
                    <span className={styles.leaderWorth}>
                      {formatCash(entry.totalNetWorth)}
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className={styles.emptyBay}>
              <p className={styles.emptyHeadline}>
                {data.leaderboard.state === "error"
                  ? "Can't load today's standings."
                  : "No completed rounds today yet."}
              </p>
              <p className={styles.emptyDetail}>
                {data.leaderboard.state === "error"
                  ? "They will be back on the next refresh."
                  : "Finish a round to put the first net worth on today's board."}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
