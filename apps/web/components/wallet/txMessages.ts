import type { AccountKind } from "../../lib/wallet/account";
import type { TxFailureKind, TxStage } from "../../lib/wallet/send";

/** Where creatures and SOL end up, in the words of the account that acts. */
export const ACCOUNT_NAMES: Readonly<Record<AccountKind, string>> = {
  guest: "your guest account",
  wallet: "your wallet",
};

const STAGE_MESSAGES: Readonly<Record<TxStage, string>> = {
  checking: "Checking with Solana before your wallet opens.",
  approving: "Approve the transaction in your wallet.",
  confirming: "Sent. Waiting for Solana to confirm it.",
};

interface FailureMessage {
  readonly title: string;
  readonly detail: string;
  /** Whether trying the same action again right away can work and is safe. */
  readonly canRetry: boolean;
}

const FAILURE_MESSAGES: Readonly<Record<TxFailureKind, FailureMessage>> = {
  rejected: {
    title: "You declined it",
    detail: "Nothing was sent.",
    canRetry: true,
  },
  "account-changed": {
    title: "Your wallet account changed",
    detail: "Nothing was sent. Close this and start again with the account you want to use.",
    canRetry: false,
  },
  wallet: {
    title: "Your wallet couldn't sign",
    detail: "Nothing was sent. Unlock the wallet, set it to devnet and try again.",
    canRetry: true,
  },
  "insufficient-funds": {
    title: "Not enough SOL",
    detail: "This wallet can't cover the amount and the network fee. Add devnet SOL and try again.",
    canRetry: true,
  },
  expired: {
    title: "The transaction expired",
    detail: "It took too long and Solana dropped it. Nothing changed, so you can try again.",
    canRetry: true,
  },
  "price-changed": {
    title: "The price changed",
    detail: "The seller set a new price before your order went through. You didn't pay for it.",
    canRetry: false,
  },
  "listing-gone": {
    title: "This listing is gone",
    detail: "It was sold or cancelled before your order went through.",
    canRetry: false,
  },
  "wrong-cluster": {
    title: "Wrong network",
    detail: "Snatchers only sends transactions on Solana devnet. Nothing was sent.",
    canRetry: false,
  },
  program: {
    title: "Solana refused the transaction",
    detail: "Nothing changed. Refresh the page and check the creature is still available.",
    canRetry: false,
  },
  network: {
    title: "Can't reach Solana",
    detail: "Nothing was sent. Check your connection and try again.",
    canRetry: true,
  },
  unconfirmed: {
    title: "Not confirmed yet",
    detail:
      "The transaction was sent but Solana hasn't answered. Check it on the explorer before you try again, so you don't do it twice.",
    canRetry: false,
  },
  busy: {
    title: "Another transaction is running",
    detail: "Wait for it to finish, then try again.",
    canRetry: true,
  },
  sample: {
    title: "Nothing was sent",
    detail: "This page shows sample data, so there is no real transaction.",
    canRetry: false,
  },
};

/** A guest has no wallet app: nothing opens and nothing can be unlocked. */
const GUEST_STAGES: Partial<Record<TxStage, string>> = {
  checking: "Checking with Solana before anything is signed.",
  approving: "Signing with your guest account.",
};

const GUEST_FAILURES: Partial<Record<TxFailureKind, FailureMessage>> = {
  "account-changed": {
    title: "This guest account is gone",
    detail: "Nothing was sent. This browser no longer holds its key, so reload the page.",
    canRetry: false,
  },
  wallet: {
    title: "Your guest account couldn't sign",
    detail: "Nothing was sent. Reload the page and try again.",
    canRetry: true,
  },
  "insufficient-funds": {
    ...FAILURE_MESSAGES["insufficient-funds"],
    detail:
      "Your guest account can't cover the amount and the network fee. Add devnet SOL and try again.",
  },
};

export function stageMessage(stage: TxStage, account: AccountKind): string {
  return (account === "guest" ? GUEST_STAGES[stage] : undefined) ?? STAGE_MESSAGES[stage];
}

export function failureMessage(kind: TxFailureKind, account: AccountKind): FailureMessage {
  return (account === "guest" ? GUEST_FAILURES[kind] : undefined) ?? FAILURE_MESSAGES[kind];
}
