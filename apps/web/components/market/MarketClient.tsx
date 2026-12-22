"use client";

import { useMemo, useState } from "react";
import { RARITIES } from "shared";
import {
  listingAction,
  selectListings,
  type MarketListing,
  type MarketSort,
  type RarityFilter,
} from "../../lib/assets/listings";
import { formatLamports } from "../../lib/assets/sol";
import { clusterLabel, shortAddress, type ChainConfigResult } from "../../lib/wallet/cluster";
import { creatureName, FreightRack, FreightSlot } from "../creatures/FreightRack";
import { useCreatureSession, useLabels, useLoad } from "../creatures/hooks";
import { MarketDialog, type OpenDialog } from "../creatures/MarketDialogs";
import creatures from "../creatures/creatures.module.css";
import { DepotShell } from "../wallet/DepotShell";
import { Notice } from "../wallet/Notice";
import { useWallet } from "../wallet/useWallet";
import { ConnectButton, WalletControl } from "../wallet/WalletControl";
import wallet from "../wallet/wallet.module.css";
import styles from "./market.module.css";

interface MarketClientProps {
  readonly chain: ChainConfigResult;
  readonly sample: boolean;
}

const RARITY_OPTIONS: readonly { value: RarityFilter; label: string }[] = [
  { value: "all", label: "All" },
  ...RARITIES.map((rarity) => ({ value: rarity.key, label: rarity.name })),
];

const SORT_OPTIONS: readonly { value: MarketSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "price-asc", label: "Lowest price first" },
  { value: "price-desc", label: "Highest price first" },
];

const NO_ITEMS: readonly MarketListing[] = [];

export function MarketClient({ chain, sample }: MarketClientProps) {
  const config = chain.state === "ok" ? chain.config : null;
  const session = useCreatureSession(config, sample);
  const source = session?.source ?? null;
  const walletHandle = useWallet(sample, session?.sampleSigner ?? null);
  const { signer, account } = walletHandle;
  const viewer = signer?.publicKey ?? null;

  const [rarity, setRarity] = useState<RarityFilter>("all");
  const [sort, setSort] = useState<MarketSort>("newest");
  const [dialog, setDialog] = useState<OpenDialog | null>(null);

  const { result, refreshing, reload } = useLoad(source ? source.loadMarket : null);
  const items = result.state === "ready" ? result.data : NO_ITEMS;
  const uris = useMemo(() => items.flatMap((item) => item.asset?.uri ?? []), [items]);
  const readLabel = useLabels(source, uris);
  const labelOf = (item: MarketListing) => (item.asset ? readLabel(item.asset.uri) : null);

  const { shown, hiddenCount, unreadCount } = selectListings(items, {
    viewer,
    rarity,
    sort,
    rarityOf: (item) => labelOf(item)?.rarity?.key ?? null,
  });

  const usable = sample || config !== null;

  const renderAction = (item: MarketListing, name: string) => {
    switch (listingAction(item, viewer)) {
      case "cancel":
        return (
          <button
            type="button"
            className={wallet.secondaryButton}
            onClick={() => signer && setDialog({ kind: "cancel", item, name, signer, account })}
          >
            Cancel listing<span className={creatures.srOnly}>: {name}</span>
          </button>
        );
      case "buy":
        return (
          <button
            type="button"
            className={wallet.primaryButton}
            onClick={() => signer && setDialog({ kind: "buy", item, name, signer, account })}
          >
            Buy<span className={creatures.srOnly}>: {name}</span>
          </button>
        );
      case "connect":
        return <ConnectButton wallet={walletHandle} />;
      case "none":
        return null;
    }
  };

  const renderBody = () => {
    if (!usable && chain.state !== "ok") {
      return <Notice title="The market isn't open here yet" detail={chain.reason} />;
    }
    if (result.state === "loading") {
      return <Notice live="status" title="Loading listings from Solana" />;
    }
    if (result.state === "failed") {
      return (
        <Notice
          live="alert"
          title="The listings didn't load"
          detail="Solana didn't answer. Nothing on the market has changed."
        >
          <button type="button" className={wallet.primaryButton} onClick={reload}>
            Try again
          </button>
        </Notice>
      );
    }

    const offeredCount = items.length - hiddenCount;
    return (
      <>
        <div className={styles.controls}>
          <fieldset className={styles.filter}>
            <legend>Rarity</legend>
            <div className={styles.filterOptions}>
              {RARITY_OPTIONS.map((option) => (
                <label key={option.value} className={styles.filterOption}>
                  <input
                    type="radio"
                    name="rarity"
                    value={option.value}
                    checked={rarity === option.value}
                    onChange={() => setRarity(option.value)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className={styles.sortGroup}>
            <label className={styles.sort}>
              Sort by
              <select value={sort} onChange={(event) => setSort(event.target.value as MarketSort)}>
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={wallet.secondaryButton}
              onClick={reload}
              disabled={refreshing}
            >
              {refreshing ? "Refreshing" : "Refresh"}
            </button>
          </div>
        </div>

        <p className={creatures.count} role="status">
          {items.length > 0 &&
            `${shown.length} ${shown.length === 1 ? "creature" : "creatures"} for sale.`}
          {unreadCount > 0 && ` ${unreadCount} more without a readable rarity, shown under All.`}
          {hiddenCount > 0 && ` ${hiddenCount} left out because the creature couldn't be verified.`}
        </p>

        {shown.length > 0 ? (
          <div className={creatures.rackSection}>
            <FreightRack label="Creatures for sale">
              {shown.map((item) => {
                const id = item.listing.asset.toBase58();
                const metadata = labelOf(item);
                const name = creatureName(metadata, item.asset?.name);
                const own = viewer !== null && item.listing.seller.equals(viewer);
                return (
                  <FreightSlot
                    key={id}
                    id={id}
                    name={name}
                    metadata={metadata}
                    price={formatLamports(item.listing.priceLamports)}
                    note={
                      own ? (
                        "Your listing"
                      ) : (
                        <>
                          Seller{" "}
                          <span title={item.listing.seller.toBase58()}>
                            {shortAddress(item.listing.seller)}
                          </span>
                        </>
                      )
                    }
                    action={renderAction(item, name)}
                  />
                );
              })}
            </FreightRack>
          </div>
        ) : (
          <div className={creatures.rackSection}>
            {offeredCount === 0 ? (
              <Notice
                title="Nothing for sale right now"
                detail="List one of your own creatures from My creatures."
              />
            ) : (
              <Notice title="No creatures of this rarity for sale">
                <button
                  type="button"
                  className={wallet.secondaryButton}
                  onClick={() => setRarity("all")}
                >
                  Show all rarities
                </button>
              </Notice>
            )}
          </div>
        )}
      </>
    );
  };

  return (
    <DepotShell
      title="Market"
      lead="Creatures other players cashed out and put up for sale. Prices are in devnet SOL."
      current="market"
      sample={sample}
      aside={
        usable && (
          <WalletControl
            wallet={walletHandle}
            clusterText={clusterLabel(config?.cluster ?? "devnet")}
            sample={sample}
          />
        )
      }
    >
      {renderBody()}
      {dialog && source && (
        <MarketDialog
          dialog={dialog}
          source={source}
          config={config}
          onSettled={reload}
          onClose={() => setDialog(null)}
        />
      )}
    </DepotShell>
  );
}
