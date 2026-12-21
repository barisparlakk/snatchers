import styles from "./landing.module.css";

const ONCHAIN_PIECES = [
  {
    name: "Ephemeral Rollups",
    detail:
      "Every step, grab, and tag during the round settles in a live session on Solana devnet.",
  },
  {
    name: "VRF",
    detail:
      "Every creature's rarity and mutation on the belt is rolled verifiably onchain before anyone can buy it.",
  },
  {
    name: "Cranks",
    detail:
      "Scheduled onchain ticks spawn the belt, pay out pedestal income every second, and ring the round bell.",
  },
  {
    name: "Session keys",
    detail:
      "Authorize once when you join so moving, locking doors, and raiding happen without wallet pop-ups.",
  },
  {
    name: "L1 steal commit",
    detail:
      "Crossing your base line with a stolen creature commits the ownership change straight back to Solana devnet.",
  },
] as const;

export function OnchainLedger() {
  return (
    <section className={styles.section} aria-labelledby="what-runs-onchain">
      <div className={styles.sectionHead}>
        <h2 id="what-runs-onchain" className={styles.sectionTitle}>
          What runs onchain
        </h2>
        <p className={styles.sectionNote}>
          Live on Solana devnet. Every rule you feel in the yard maps to an onchain step.
        </p>
      </div>

      <dl className={styles.ledger}>
        {ONCHAIN_PIECES.map((piece) => (
          <div key={piece.name} className={styles.ledgerRow}>
            <dt className={styles.ledgerTerm}>{piece.name}</dt>
            <dd className={styles.ledgerDesc}>{piece.detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
