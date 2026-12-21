"use client";

import { useState } from "react";
import wallet from "../wallet/wallet.module.css";
import { canChoose, getCreatureActions, type CreatureActionKind } from "./creatureActions";
import styles from "./results.module.css";

const ACTION_LABELS: Readonly<Record<CreatureActionKind, string>> = {
  "cash-out": "Cash out",
  "sell-to-bank": "Sell to bank",
};

/** Per-creature choice after the bell. Renders nothing until an action really exists. */
export function CreatureChoices() {
  const actions = getCreatureActions();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!canChoose(actions)) return null;

  return (
    <section className={styles.section} aria-labelledby="choices-heading">
      <h2 id="choices-heading" className={styles.sectionTitle}>
        Your creatures
      </h2>
      <ul className={styles.choices}>
        {actions.creatures.map((creature) => (
          <li key={creature.id}>
            <span>{creature.label}</span>
            {actions.supported.map((kind) => (
              <button
                key={kind}
                type="button"
                className={wallet.secondaryButton}
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  actions
                    .run(kind, creature)
                    .then(
                      () => setMessage(`${ACTION_LABELS[kind]} finished for ${creature.label}.`),
                      () => setMessage(`${ACTION_LABELS[kind]} failed for ${creature.label}.`),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                {ACTION_LABELS[kind]}
              </button>
            ))}
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </section>
  );
}
