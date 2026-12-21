import { PublicKey, type Connection } from "@solana/web3.js";
import { DEFAULT_L1_RPC_URL } from "sdk";

export type Cluster = "devnet" | "localnet";

/** Plain data, so server components can pass it to client components. */
export interface ChainConfig {
  readonly cluster: Cluster;
  readonly rpcUrl: string;
  readonly collection: string;
}

export type ChainConfigResult =
  | { readonly state: "ok"; readonly config: ChainConfig }
  | { readonly state: "unconfigured"; readonly reason: string }
  | { readonly state: "refused"; readonly reason: string };

export type ChainEnv = Readonly<Record<string, string | undefined>>;

const LOCALNET_RPC_URL = "http://127.0.0.1:8899";

const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

const REFUSED = "Snatchers runs on Solana devnet only. This site is set up for another network.";

const BAD_RPC_URL = "The Solana RPC address isn't valid.";

export type ExplorerTarget = Pick<ChainConfig, "cluster" | "rpcUrl">;

function resolveNetwork(
  env: ChainEnv,
):
  | { readonly state: "ok"; readonly network: ExplorerTarget }
  | Exclude<ChainConfigResult, { state: "ok" }> {
  const cluster = env.NEXT_PUBLIC_SOLANA_CLUSTER?.trim() || "devnet";
  if (cluster !== "devnet" && cluster !== "localnet") return { state: "refused", reason: REFUSED };

  const rpcUrl =
    env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() ||
    (cluster === "devnet" ? DEFAULT_L1_RPC_URL : LOCALNET_RPC_URL);
  if (!URL.canParse(rpcUrl) || !/^https?:$/.test(new URL(rpcUrl).protocol)) {
    return { state: "unconfigured", reason: BAD_RPC_URL };
  }
  if (/mainnet/i.test(rpcUrl)) return { state: "refused", reason: REFUSED };
  return { state: "ok", network: { cluster, rpcUrl } };
}

/** Where explorer links point, or `null` when the network isn't set up. Needs no collection. */
export function resolveExplorerTarget(env: ChainEnv): ExplorerTarget | null {
  const result = resolveNetwork(env);
  return result.state === "ok" ? result.network : null;
}

/** Resolves the cluster, RPC and collection from env. An unset cluster means devnet. */
export function resolveChainConfig(env: ChainEnv): ChainConfigResult {
  const result = resolveNetwork(env);
  if (result.state !== "ok") return result;

  const collection = env.NEXT_PUBLIC_CORE_COLLECTION?.trim();
  if (!collection) {
    return { state: "unconfigured", reason: "The creature collection isn't set up yet." };
  }
  try {
    return {
      state: "ok",
      config: { ...result.network, collection: new PublicKey(collection).toBase58() },
    };
  } catch {
    return { state: "unconfigured", reason: "The creature collection address isn't valid." };
  }
}

/** Confirms from the genesis hash that the RPC really serves the configured cluster. */
export async function isExpectedCluster(
  connection: Pick<Connection, "getGenesisHash">,
  cluster: Cluster,
): Promise<boolean> {
  const hash = await connection.getGenesisHash();
  return cluster === "devnet" ? hash === DEVNET_GENESIS_HASH : hash !== MAINNET_GENESIS_HASH;
}

export function clusterLabel(cluster: Cluster): string {
  return cluster === "devnet" ? "Solana devnet" : "Solana localnet";
}

const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

/** Explorer link for a transaction, or `null` when the text can't be a signature. */
export function explorerTxUrl(signature: string, target: ExplorerTarget): string | null {
  if (!BASE58_SIGNATURE.test(signature)) return null;
  const query =
    target.cluster === "devnet"
      ? "cluster=devnet"
      : `cluster=custom&customUrl=${encodeURIComponent(target.rpcUrl)}`;
  return `https://explorer.solana.com/tx/${signature}?${query}`;
}

export function shortAddress(address: PublicKey | string): string {
  const text = typeof address === "string" ? address : address.toBase58();
  return text.length <= 10 ? text : `${text.slice(0, 4)}…${text.slice(-4)}`;
}
