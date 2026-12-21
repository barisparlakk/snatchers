"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { formatLamports } from "../../lib/assets/sol";
import { clusterLabel, type ChainConfigResult } from "../../lib/wallet/cluster";
import { DepotShell } from "../wallet/DepotShell";
import { Notice } from "../wallet/Notice";
import { useWallet } from "../wallet/useWallet";
import { ConnectButton, WalletControl } from "../wallet/WalletControl";
import wallet from "../wallet/wallet.module.css";
import { creatureName, FreightRack, FreightSlot } from "./FreightRack";
import { useCreatureSession, useLabels, useLoad } from "./hooks";
import { MarketDialog, type OpenDialog } from "./MarketDialogs";
import styles from "./creatures.module.css";

interface MyCreaturesClientProps {
  readonly chain: ChainConfigResult;
  readonly sample: boolean;
}

const NO_URIS: readonly string[] = [];

export function MyCreaturesClient({ chain, sample }: MyCreaturesClientProps) {
  const config = chain.state === "ok" ? chain.config : null;
  const session = useCreatureSession(config, sample);
  const source = session?.source ?? null;
  const walletHandle = useWallet(sample, session?.sampleSigner ?? null);
  const { signer } = walletHandle;
  const [dialog, setDialog] = useState<OpenDialog | null>(null);

  const load = useMemo(() => {
    if (!source || !signer) return null;
    return async () => {
      const [owned, listed] = await Promise.all([
        source.loadOwned(signer.publicKey),
        source.loadListedBy(signer.publicKey),
      ]);
      return { owned, listed };
    };
  }, [source, signer]);
  const { result, refreshing, reload } = useLoad(load);

  const uris = useMemo(
    () =>
      result.state === "ready"
        ? [...result.data.owned, ...result.data.listed.flatMap((item) => item.asset ?? [])].map(
            (asset) => asset.uri,
          )
        : NO_URIS,
    [result],
  );
  const readLabel = useLabels(source, uris);

  const usable = sample || config !== null;

  const renderBody = () => {
    if (!usable && chain.state !== "ok") {
      return <Notice title="My creatures isn't available here yet" detail={chain.reason} />;
    }
    if (!signer) {
      const { status } = walletHandle.snapshot;
      if (status === "detecting") {
        return <Notice live="status" title="Looking for your wallet" />;
      }
      return (
        <Notice
          title={
            status === "not-installed"
              ? "You need a Solana wallet to see your creatures"
              : "Connect your wallet to see your creatures"
          }
          detail="Creatures you cashed out or bought live in your wallet. Connecting only shares your address."
        >
          <ConnectButton wallet={walletHandle} />
        </Notice>
      );
    }
    if (result.state === "loading") {
      return <Notice live="status" title="Loading your creatures from Solana" />;
    }
    if (result.state === "failed") {
      return (
        <Notice
          live="alert"
          title="Your creatures didn't load"
          detail="Solana didn't answer. Your creatures are safe in your wallet."
        >
          <button type="button" className={wallet.primaryButton} onClick={reload}>
            Try again
          </button>
        </Notice>
      );
    }

    const { owned, listed } = result.data;
    if (owned.length === 0 && listed.length === 0) {
      return (
        <Notice
          title="No creatures in this wallet"
          detail="Buy one on the market and it shows up here."
        >
          <Link href="/market" className={wallet.primaryButton}>
            Go to the market
          </Link>
        </Notice>
      );
    }

    return (
      <>
        <div className={styles.toolbar}>
          <p className={styles.count}>
            {owned.length} in your wallet, {listed.length} listed
          </p>
          <button
            type="button"
            className={wallet.secondaryButton}
            onClick={reload}
            disabled={refreshing}
          >
            {refreshing ? "Refreshing" : "Refresh"}
          </button>
        </div>

        {owned.length > 0 && (
          <section aria-labelledby="owned-heading" className={styles.rackSection}>
            <h2 id="owned-heading" className={styles.rackTitle}>
              In your wallet
            </h2>
            <FreightRack label="Creatures in your wallet">
              {owned.map((asset) => {
                const id = asset.address.toBase58();
                const metadata = readLabel(asset.uri);
                const name = creatureName(metadata, asset.name);
                return (
                  <FreightSlot
                    key={id}
                    id={id}
                    name={name}
                    metadata={metadata}
                    action={
                      <button
                        type="button"
                        className={wallet.primaryButton}
                        onClick={() =>
                          setDialog({ kind: "list", asset: asset.address, name, signer })
                        }
                      >
                        List for sale<span className={styles.srOnly}>: {name}</span>
                      </button>
                    }
                  />
                );
              })}
            </FreightRack>
          </section>
        )}

        {listed.length > 0 && (
          <section aria-labelledby="listed-heading" className={styles.rackSection}>
            <h2 id="listed-heading" className={styles.rackTitle}>
              Listed for sale
            </h2>
            <FreightRack label="Creatures you listed">
              {listed.map((item) => {
                const id = item.listing.asset.toBase58();
                const metadata = item.asset ? readLabel(item.asset.uri) : null;
                const name = creatureName(metadata, item.asset?.name);
                return (
                  <FreightSlot
                    key={id}
                    id={id}
                    name={name}
                    metadata={metadata}
                    price={formatLamports(item.listing.priceLamports)}
                    note={
                      item.problem
                        ? "The market no longer holds this creature."
                        : "Listed. Held by the market until it sells."
                    }
                    action={
                      <button
                        type="button"
                        className={wallet.secondaryButton}
                        onClick={() => setDialog({ kind: "cancel", item, name, signer })}
                      >
                        Cancel listing<span className={styles.srOnly}>: {name}</span>
                      </button>
                    }
                  />
                );
              })}
            </FreightRack>
          </section>
        )}
      </>
    );
  };

  return (
    <DepotShell
      title="My creatures"
      lead="Every creature you own, and the ones you put up for sale."
      current="me"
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
