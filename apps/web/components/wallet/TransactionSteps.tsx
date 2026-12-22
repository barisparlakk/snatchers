"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AccountKind } from "../../lib/wallet/account";
import { explorerTxUrl, type ChainConfig } from "../../lib/wallet/cluster";
import type { TxOutcome, TxStage } from "../../lib/wallet/send";
import { failureMessage, stageMessage } from "./txMessages";
import styles from "./wallet.module.css";

interface TransactionStepsProps {
  readonly account: AccountKind;
  readonly confirmLabel: string;
  readonly successTitle: string;
  readonly successDetail: string;
  readonly config: ChainConfig | null;
  readonly submit: (onStage: (stage: TxStage) => void) => Promise<TxOutcome>;
  readonly onSettled: (outcome: TxOutcome) => void;
  readonly onRunningChange: (running: boolean) => void;
  readonly close: () => void;
  /** Goes back to editing. Without it the second button closes the dialog. */
  readonly onBack?: () => void;
  readonly children: ReactNode;
}

type Phase =
  | { readonly name: "review" }
  | { readonly name: "running"; readonly stage: TxStage }
  | { readonly name: "done"; readonly outcome: TxOutcome };

/** Review, send and result of one transaction, inside a `Dialog`. */
export function TransactionSteps(props: TransactionStepsProps) {
  const [phase, setPhase] = useState<Phase>({ name: "review" });
  const running = useRef(false);
  const result = useRef<HTMLDivElement>(null);

  // The pressed button is replaced by the result, so move focus to it.
  useEffect(() => {
    if (phase.name !== "review") result.current?.focus();
  }, [phase.name]);

  const run = async () => {
    if (running.current) return;
    running.current = true;
    props.onRunningChange(true);
    setPhase({ name: "running", stage: "checking" });
    const outcome = await props.submit((stage) => setPhase({ name: "running", stage }));
    running.current = false;
    props.onRunningChange(false);
    setPhase({ name: "done", outcome });
    props.onSettled(outcome);
  };

  if (phase.name === "review") {
    // No wallet asks a guest again, so a second Enter must not confirm by accident.
    const isGuest = props.account === "guest";
    return (
      <>
        {props.children}
        {isGuest && (
          <p className={styles.confirmNote}>
            Your guest account signs this as soon as you confirm. No wallet opens to ask again.
          </p>
        )}
        <div className={styles.dialogActions}>
          <button type="button" className={styles.primaryButton} onClick={run} autoFocus={!isGuest}>
            {props.confirmLabel}
          </button>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={props.onBack ?? props.close}
            autoFocus={isGuest}
            data-initial-focus={isGuest || undefined}
          >
            {props.onBack ? "Change price" : "Not now"}
          </button>
        </div>
      </>
    );
  }

  if (phase.name === "running") {
    return (
      <>
        {props.children}
        <div ref={result} tabIndex={-1} className={styles.txStatus} role="status">
          <span className={styles.txBar} aria-hidden="true" />
          {stageMessage(phase.stage, props.account)}
        </div>
      </>
    );
  }

  const { outcome } = phase;
  const failure = outcome.ok ? null : failureMessage(outcome.kind, props.account);
  const link =
    outcome.signature && props.config ? explorerTxUrl(outcome.signature, props.config) : null;
  return (
    <>
      <div ref={result} tabIndex={-1} className={styles.txResult} role="status">
        <h3 className={failure ? styles.txFailed : styles.txDone}>
          {failure ? failure.title : props.successTitle}
        </h3>
        <p>{failure ? failure.detail : props.successDetail}</p>
        {!outcome.ok && outcome.detail && <p>Reason given: {outcome.detail}.</p>}
        {link && (
          <a href={link} target="_blank" rel="noopener noreferrer" className={styles.textLink}>
            View transaction on Solana Explorer
          </a>
        )}
      </div>
      <div className={styles.dialogActions}>
        {failure?.canRetry && (
          <button type="button" className={styles.primaryButton} onClick={run}>
            Try again
          </button>
        )}
        <button
          type="button"
          className={failure?.canRetry ? styles.secondaryButton : styles.primaryButton}
          onClick={props.close}
        >
          Close
        </button>
      </div>
    </>
  );
}
