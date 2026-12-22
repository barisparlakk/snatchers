"use client";

import { useId, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import type { TransactionSigner } from "sdk";
import type { MarketListing } from "../../lib/assets/listings";
import { formatLamports, parseSolToLamports, SOL_PARSE_MESSAGES } from "../../lib/assets/sol";
import type { CreatureSource, MarketAction } from "../../lib/assets/source";
import type { AccountKind } from "../../lib/wallet/account";
import { shortAddress, type ChainConfig } from "../../lib/wallet/cluster";
import type { TxOutcome } from "../../lib/wallet/send";
import { Dialog } from "../wallet/Dialog";
import { TransactionSteps } from "../wallet/TransactionSteps";
import { ACCOUNT_NAMES } from "../wallet/txMessages";
import wallet from "../wallet/wallet.module.css";
import { Docket } from "./FreightRack";
import styles from "./creatures.module.css";

/** The signer is kept from the moment of opening, so an account switch can't change who acts. */
export type OpenDialog = {
  readonly name: string;
  readonly signer: TransactionSigner;
  readonly account: AccountKind;
} & (
  | { readonly kind: "list"; readonly asset: PublicKey }
  | { readonly kind: "buy" | "cancel"; readonly item: MarketListing }
);

interface MarketDialogProps {
  readonly dialog: OpenDialog;
  readonly source: CreatureSource;
  readonly config: ChainConfig | null;
  readonly onSettled: (outcome: TxOutcome) => void;
  readonly onClose: () => void;
}

const TITLES = {
  list: "List for sale",
  buy: "Buy this creature",
  cancel: "Cancel this listing",
} as const;

/** List, buy or cancel. Always acts on the price it shows, never on a refreshed one. */
export function MarketDialog(props: MarketDialogProps) {
  const { dialog } = props;
  const holder = ACCOUNT_NAMES[dialog.account];
  const [running, setRunning] = useState(false);
  const [priceLamports, setPriceLamports] = useState<bigint | null>(null);
  const [priceText, setPriceText] = useState("");

  const steps = (action: MarketAction, close: () => void) => ({
    account: dialog.account,
    config: props.config,
    submit: (onStage: Parameters<CreatureSource["submit"]>[2]) =>
      props.source.submit(dialog.signer, action, onStage),
    onSettled: props.onSettled,
    onRunningChange: setRunning,
    close,
  });

  return (
    <Dialog title={TITLES[dialog.kind]} locked={running} onClose={props.onClose}>
      {(close) => {
        if (dialog.kind === "list") {
          if (priceLamports === null) {
            return (
              <PriceForm
                name={dialog.name}
                text={priceText}
                onText={setPriceText}
                onPrice={setPriceLamports}
                onCancel={close}
              />
            );
          }
          const price = `${formatLamports(priceLamports)} SOL`;
          return (
            <TransactionSteps
              {...steps({ kind: "list", asset: dialog.asset, priceLamports }, close)}
              confirmLabel={`List for ${price}`}
              successTitle="Listed"
              successDetail={`${dialog.name} is on the market for ${price}.`}
              onBack={() => setPriceLamports(null)}
            >
              <Docket
                lines={[
                  ["Creature", dialog.name],
                  ["You get", price],
                ]}
              />
              <p className={styles.dialogNote}>
                The market holds the creature until it sells or you cancel. A small deposit comes
                back to you then.
              </p>
            </TransactionSteps>
          );
        }

        const { listing, problem } = dialog.item;
        const price = `${formatLamports(listing.priceLamports)} SOL`;
        if (dialog.kind === "buy") {
          return (
            <TransactionSteps
              {...steps({ kind: "buy", listing }, close)}
              confirmLabel={`Buy for ${price}`}
              successTitle="Bought"
              successDetail={`${dialog.name} is in ${holder}.`}
            >
              <Docket
                lines={[
                  ["Creature", dialog.name],
                  ["You pay", price],
                  ["Seller", shortAddress(listing.seller)],
                ]}
              />
              <p className={styles.dialogNote}>A small network fee is added.</p>
            </TransactionSteps>
          );
        }
        return (
          <TransactionSteps
            {...steps({ kind: "cancel", listing }, close)}
            confirmLabel="Cancel listing"
            successTitle="Listing cancelled"
            successDetail={
              problem
                ? `The listing is closed and its deposit is back in ${holder}.`
                : `${dialog.name} is back in ${holder}.`
            }
          >
            <Docket
              lines={[
                ["Creature", dialog.name],
                ["Listed for", price],
              ]}
            />
            <p className={styles.dialogNote}>
              {problem
                ? "The market no longer holds this creature. Cancelling returns your deposit."
                : `The creature and your deposit come back to ${holder}.`}
            </p>
          </TransactionSteps>
        );
      }}
    </Dialog>
  );
}

interface PriceFormProps {
  readonly name: string;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly onPrice: (lamports: bigint) => void;
  readonly onCancel: () => void;
}

function PriceForm({ name, text, onText, onPrice, onCancel }: PriceFormProps) {
  const inputId = useId();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseSolToLamports(text);
        if (parsed.ok) {
          onPrice(parsed.lamports);
        } else {
          setError(SOL_PARSE_MESSAGES[parsed.error]);
          document.getElementById(inputId)?.focus();
        }
      }}
    >
      <p className={styles.dialogNote}>{name}</p>
      <label htmlFor={inputId} className={styles.priceLabel}>
        Price in SOL
      </label>
      <input
        id={inputId}
        className={styles.priceInput}
        inputMode="decimal"
        autoComplete="off"
        autoFocus
        maxLength={32}
        value={text}
        aria-invalid={error !== null}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => {
          onText(event.target.value);
          setError(null);
        }}
      />
      {error && (
        <p id={errorId} role="alert" className={styles.priceError}>
          {error}
        </p>
      )}
      <div className={wallet.dialogActions}>
        <button type="submit" className={wallet.primaryButton}>
          Review listing
        </button>
        <button type="button" className={wallet.secondaryButton} onClick={onCancel}>
          Not now
        </button>
      </div>
    </form>
  );
}
