"use client";

import Link from "next/link";
import type { AccountKind } from "../../lib/wallet/account";
import { shortAddress } from "../../lib/wallet/cluster";
import { getPlayTarget } from "../landing/playTarget";
import type { WalletHandle } from "./useWallet";
import styles from "./wallet.module.css";

export const WALLET_INSTALL_URL = "https://phantom.com/download";

interface WalletControlProps {
  readonly wallet: WalletHandle;
  readonly clusterText: string;
  readonly sample: boolean;
}

/** Wallet button of the action the current state needs. Renders nothing when connected. */
export function ConnectButton({ wallet }: { readonly wallet: WalletHandle }) {
  const { status } = wallet.snapshot;
  if (status === "connected") return null;
  if (status === "not-installed") {
    return (
      <a
        className={styles.primaryButton}
        href={WALLET_INSTALL_URL}
        target="_blank"
        rel="noopener noreferrer"
      >
        Get Phantom
      </a>
    );
  }
  const waiting = status === "detecting" || status === "connecting";
  return (
    <button
      type="button"
      className={styles.primaryButton}
      onClick={wallet.connect}
      disabled={waiting}
    >
      {status === "connecting" ? "Approve in your wallet" : "Connect wallet"}
    </button>
  );
}

const ACCOUNTS: readonly { value: AccountKind; label: string }[] = [
  { value: "guest", label: "Guest" },
  { value: "wallet", label: "Wallet" },
];

function AccountSwitch({ wallet }: { readonly wallet: WalletHandle }) {
  return (
    <fieldset className={styles.accountSwitch}>
      <legend className={styles.accountLegend}>Account to use</legend>
      {ACCOUNTS.map(({ value, label }) => (
        <label key={value} className={styles.accountOption}>
          <input
            type="radio"
            name="account"
            value={value}
            checked={wallet.account === value}
            onChange={() => wallet.switchTo(value)}
          />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function WalletControl({ wallet, clusterText, sample }: WalletControlProps) {
  const { snapshot } = wallet;
  const isGuest = wallet.account === "guest";
  return (
    <section className={styles.walletBox} aria-label="Account">
      {wallet.canSwitch && <AccountSwitch wallet={wallet} />}
      <div className={styles.walletText} role="status">
        <span className={styles.walletMain}>
          {snapshot.status === "connected" && (
            <>
              {sample ? "Sample wallet " : isGuest ? "Guest account " : "Wallet "}
              <span title={snapshot.signer.publicKey.toBase58()}>
                {shortAddress(snapshot.signer.publicKey)}
              </span>
            </>
          )}
          {snapshot.status === "detecting" && "Looking for a wallet"}
          {snapshot.status === "connecting" && "Waiting for your wallet"}
          {snapshot.status === "disconnected" && "No wallet connected"}
          {snapshot.status === "not-installed" && "No Solana wallet in this browser"}
        </span>
        <span className={styles.walletNote}>{clusterText}, not real money</span>
        {snapshot.status === "disconnected" && snapshot.notice && (
          <span className={styles.walletWarning}>{snapshot.notice}</span>
        )}
        {wallet.canStartAsGuest && (
          <Link href={getPlayTarget()} className={styles.textLink}>
            Play as guest instead
          </Link>
        )}
      </div>
      {snapshot.status === "connected" ? (
        !sample &&
        !isGuest && (
          <button type="button" className={styles.secondaryButton} onClick={wallet.disconnect}>
            Disconnect
          </button>
        )
      ) : (
        <ConnectButton wallet={wallet} />
      )}
    </section>
  );
}
