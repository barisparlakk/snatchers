"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatCash } from "@/game/hud";
import { bankValue, creatureName, type LiveSession, type OwnedCreature } from "@/game/net";
import { RARITY_BY_ID, type RarityId } from "shared";
import live from "./live.module.css";

type Settlement = "settling" | "settled" | "late";

type CashOut =
  | { readonly state: "sending" }
  | { readonly state: "done"; readonly url: string | null }
  | { readonly state: "failed" };

interface RoundOverProps {
  readonly session: LiveSession;
}

/** Ranking after the bell, and the creatures the player can turn into NFTs. */
export function RoundOver({ session }: RoundOverProps) {
  const [ranking, setRanking] = useState(() => session.ranking());
  const [settlement, setSettlement] = useState<Settlement>("settling");
  const [creatures, setCreatures] = useState<readonly OwnedCreature[]>([]);
  const [cashOuts, setCashOuts] = useState<Readonly<Record<string, CashOut>>>({});
  const [canCashOut, setCanCashOut] = useState(true);
  const [attempt, setAttempt] = useState(0);

  // The last accounts of the round arrive just after the bell. Once settled, Solana has the result.
  const isSettled = settlement === "settled";
  useEffect(() => {
    if (isSettled) return;
    const stop = session.round.feed.onUpdate(() => setRanking(session.ranking()));
    return () => void stop();
  }, [session, isSettled]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      session
        .settle()
        .then(() =>
          Promise.all([session.ownedCreatures(), session.canCashOut(), session.finalRanking()]),
        )
        .then(
          ([owned, affordable, final]) => {
            if (cancelled) return;
            setRanking(final);
            setCreatures(owned);
            setCanCashOut(affordable);
            setSettlement("settled");
          },
          (error: unknown) => {
            console.warn("[settle]", error);
            if (!cancelled) setSettlement("late");
          },
        );
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [session, attempt]);

  const cashOut = async (owned: OwnedCreature) => {
    const id = owned.creature.id.toString();
    const update = (next: CashOut) => setCashOuts((current) => ({ ...current, [id]: next }));
    update({ state: "sending" });
    try {
      const { transactionUrl } = await session.cashOut(owned);
      update({ state: "done", url: transactionUrl });
    } catch (error) {
      console.warn("[cash out]", error);
      update({ state: "failed" });
    }
    await session.canCashOut().then(setCanCashOut, () => undefined);
  };

  const place = ranking.findIndex((row) => row.isLocal) + 1;
  return (
    <section className={live.over} aria-labelledby="round-over-title">
      <h1 id="round-over-title" className={live.gateTitle}>
        {place === 1
          ? "You run this depot"
          : place > 0
            ? `You came ${ordinal(place)}`
            : "Round over"}
      </h1>
      <ol className={live.ranking}>
        {ranking.map((row) => (
          <li key={row.baseIndex} className={row.isLocal ? live.me : undefined}>
            <span>{row.isLocal ? `${row.name} (You)` : row.name}</span>
            <span>{formatCash(row.netWorthMilli)}</span>
          </li>
        ))}
      </ol>

      <h2 className={live.overHeading}>Your creatures</h2>
      <div aria-live="polite">
        {settlement === "settling" ? (
          <p className={live.gateDetail}>Writing the round to Solana. This takes a few seconds.</p>
        ) : null}
        {settlement === "late" ? (
          <p className={live.gateDetail}>
            The round isn&apos;t on Solana yet.{" "}
            <button
              type="button"
              className={live.link}
              onClick={() => {
                setSettlement("settling");
                setAttempt((value) => value + 1);
              }}
            >
              Check again
            </button>
          </p>
        ) : null}
        {settlement === "settled" && creatures.length > 0 && !canCashOut ? (
          <p className={live.gateDetail}>
            Your guest wallet is out of devnet SOL. The other creatures stay yours in this room.
          </p>
        ) : null}
        {settlement === "settled" && creatures.length === 0 ? (
          <p className={live.gateDetail}>Nothing left on your pedestals this time.</p>
        ) : null}
      </div>
      {creatures.length > 0 ? (
        <ul className={live.creatures}>
          {creatures.map((owned) => {
            const { creature } = owned;
            const id = creature.id.toString();
            const status = cashOuts[id];
            return (
              <li key={id}>
                <span>
                  {creatureName(creature)}
                  <small>
                    {RARITY_BY_ID[creature.rarity as RarityId].name}, worth {bankValue(creature)}
                    {creature.stealCount > 0 ? `, stolen ${creature.stealCount}×` : ""}
                  </small>
                </span>
                {status?.state === "done" ? (
                  status.url ? (
                    <a className={live.link} href={status.url} target="_blank" rel="noreferrer">
                      NFT minted. View on Solana
                    </a>
                  ) : (
                    <span>NFT minted</span>
                  )
                ) : canCashOut || status?.state === "sending" ? (
                  <button
                    type="button"
                    className={live.primary}
                    disabled={status?.state === "sending"}
                    onClick={() => void cashOut(owned)}
                  >
                    {status?.state === "sending"
                      ? "Minting…"
                      : status?.state === "failed"
                        ? "Try again"
                        : "Cash out as NFT"}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {Object.values(cashOuts).some(({ state }) => state === "done") ? (
        <Link className={live.link} href="/me">
          See or sell it in My creatures
        </Link>
      ) : null}

      <div className={live.actions}>
        <button
          type="button"
          className={live.secondary}
          // A full load: the router still thinks this page is the lobby it started as.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          onClick={() => window.location.assign("/play/lobby")}
        >
          Play another round
        </button>
        <Link className={live.secondary} href="/">
          Back to the start
        </Link>
      </div>
    </section>
  );
}

function ordinal(place: number): string {
  return ["", "first", "second", "third", "fourth", "fifth", "sixth"][place] ?? `${place}th`;
}
