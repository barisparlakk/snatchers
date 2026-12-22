import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MarketListing } from "../../lib/assets/listings";
import { key } from "../../lib/assets/testing";
import type { AccountKind } from "../../lib/wallet/account";
import { failureMessage, stageMessage } from "../wallet/txMessages";
import { MarketDialog, type OpenDialog } from "./MarketDialogs";

const item = {
  listing: {
    address: key(3),
    asset: key(4),
    seller: key(5),
    priceLamports: 250_000_000n,
    createdAt: 1n,
    bump: 255,
  },
  asset: null,
  problem: null,
} as unknown as MarketListing;

function open(account: AccountKind, action: "list" | "buy" | "cancel") {
  const submit = vi.fn();
  const signTransaction = vi.fn();
  const base = { name: "Forklift Ox", account, signer: { publicKey: key(1), signTransaction } };
  const dialog: OpenDialog =
    action === "list" ? { ...base, kind: action, asset: key(4) } : { ...base, kind: action, item };
  const html = renderToStaticMarkup(
    createElement(MarketDialog, {
      dialog,
      source: { submit } as never,
      config: null,
      onSettled: vi.fn(),
      onClose: vi.fn(),
    }),
  );
  return { html, submit, signTransaction };
}

/** The button the keyboard lands on when the dialog opens. */
const initialFocus = (html: string) =>
  /<button[^>]*data-initial-focus[^>]*>([^<]*)/.exec(html)?.[1] ?? null;

describe("confirming as a guest", () => {
  it("asks with the price and the consequence, and signs nothing by opening", () => {
    const buy = open("guest", "buy");
    expect(buy.html).toContain("You pay");
    expect(buy.html).toContain("Buy for 0.25 SOL");
    const cancel = open("guest", "cancel");
    expect(cancel.html).toContain("Listed for");
    expect(cancel.html).toContain("0.25 SOL");
    expect(cancel.html).toContain("come back to your guest account");

    for (const dialog of [buy, cancel]) {
      expect(dialog.html).toContain("signs this as soon as you confirm");
      expect(dialog.submit).not.toHaveBeenCalled();
      expect(dialog.signTransaction).not.toHaveBeenCalled();
    }
  });

  it("starts a listing with the price, before there is anything to confirm", () => {
    const { html, submit } = open("guest", "list");
    expect(html).toContain("Price in SOL");
    expect(html).toContain("Review listing");
    expect(submit).not.toHaveBeenCalled();
  });

  it("puts the keyboard on the way out, so Enter twice doesn't buy", () => {
    expect(initialFocus(open("guest", "buy").html)).toBe("Not now");
    expect(initialFocus(open("guest", "cancel").html)).toBe("Not now");
    expect(initialFocus(open("wallet", "buy").html)).toBeNull();
  });

  it("leaves the wallet dialogs as they were", () => {
    const { html } = open("wallet", "cancel");
    expect(html).toContain("come back to your wallet");
    expect(html).not.toContain("guest");
  });
});

describe("transaction messages", () => {
  it("never sends a guest to a wallet app", () => {
    for (const stage of ["checking", "approving", "confirming"] as const) {
      expect(stageMessage(stage, "guest")).not.toMatch(/wallet/i);
    }
    for (const kind of ["account-changed", "wallet", "insufficient-funds", "network"] as const) {
      const { title, detail } = failureMessage(kind, "guest");
      expect(`${title} ${detail}`).not.toMatch(/wallet/i);
    }
    expect(failureMessage("insufficient-funds", "guest").title).toBe("Not enough SOL");
    expect(stageMessage("approving", "wallet")).toBe("Approve the transaction in your wallet.");
  });
});
