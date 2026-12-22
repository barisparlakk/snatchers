import {
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { parseMarketError, type TransactionSigner } from "sdk";
import { encodeBase58 } from "./base58";
import { isExpectedCluster, type Cluster } from "./cluster";
import { toWalletError } from "./provider";

export type TxStage = "checking" | "approving" | "confirming";

export type TxFailureKind =
  | "rejected"
  | "account-changed"
  | "wallet"
  | "insufficient-funds"
  | "expired"
  | "price-changed"
  | "listing-gone"
  | "wrong-cluster"
  | "program"
  | "network"
  /** Sent, but the result is unknown. Sending again could repeat the action. */
  | "unconfirmed"
  | "busy"
  | "sample";

export type TxOutcome =
  | { readonly ok: true; readonly signature: string }
  | {
      readonly ok: false;
      readonly kind: TxFailureKind;
      readonly detail?: string;
      readonly signature?: string;
    };

type TxFailure = Extract<TxOutcome, { ok: false }>;

export type SendConnection = Pick<
  Connection,
  | "getGenesisHash"
  | "getLatestBlockhash"
  | "simulateTransaction"
  | "sendRawTransaction"
  | "getSignatureStatuses"
  | "getBlockHeight"
  | "getTransaction"
>;

export interface SendParams {
  readonly connection: SendConnection;
  readonly cluster: Cluster;
  readonly signer: TransactionSigner;
  readonly instruction: TransactionInstruction;
  readonly onStage?: (stage: TxStage) => void;
  readonly wait?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const POLL_INTERVAL_MS = 1_500;
/** A blockhash lives for about 60 to 90 s, so an answer is known well before this. */
const CONFIRM_TIMEOUT_MS = 150_000;

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : (JSON.stringify(err) ?? "");
}

function errorLogs(err: unknown): string[] {
  if (typeof err !== "object" || err === null) return [];
  const logs = (err as { logs?: unknown }).logs;
  return Array.isArray(logs) ? logs.filter((line): line is string => typeof line === "string") : [];
}

/** Turns an error reported by Solana (simulation, preflight or execution) into a failure kind. */
export function classifyChainError(err: unknown, logs: readonly string[] = []): TxFailure {
  const marketError = parseMarketError(err, { logs: [...logs] });
  if (marketError) {
    switch (marketError.errorName) {
      case "PriceMismatch":
        return { ok: false, kind: "price-changed" };
      case "InvalidSeller":
      case "AssetNotEscrowed":
        return { ok: false, kind: "listing-gone" };
      default:
        return { ok: false, kind: "program", detail: marketError.programMessage };
    }
  }

  const text = [errorText(err), ...logs].join("\n");
  if (/blockhash ?not ?found|block height exceeded/i.test(text)) {
    return { ok: false, kind: "expired" };
  }
  // A fee payer that never held SOL is `AccountNotFound` or `InvalidAccountForFee`.
  if (
    /insufficient ?(funds|lamports)|\bAccountNotFound|InvalidAccountForFee|no record of a prior credit/i.test(
      text,
    )
  ) {
    return { ok: false, kind: "insufficient-funds" };
  }
  // The listing account is closed once the creature is sold or the listing is cancelled.
  if (/account: listing\. Error Code: AccountNotInitialized/.test(text)) {
    return { ok: false, kind: "listing-gone" };
  }
  return { ok: false, kind: "program" };
}

/** True when the RPC answered and refused, so the transaction was not forwarded. */
function wasRefusedByRpc(err: unknown): boolean {
  return errorLogs(err).length > 0 || /simulation failed|blockhash not found/i.test(errorText(err));
}

async function fetchLogs(connection: SendConnection, signature: string): Promise<string[]> {
  try {
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    return tx?.meta?.logMessages ?? [];
  } catch {
    return [];
  }
}

async function waitForResult(
  params: SendParams,
  signature: string,
  lastValidBlockHeight: number,
): Promise<TxOutcome> {
  const { connection } = params;
  const wait = params.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = params.now ?? Date.now;
  const deadline = now() + CONFIRM_TIMEOUT_MS;
  let pastLastBlock = false;

  while (now() < deadline) {
    try {
      const { value } = await connection.getSignatureStatuses(
        [signature],
        // Once the blockhash is dead, look in the full history before calling it expired.
        { searchTransactionHistory: pastLastBlock },
      );
      const status = value[0];
      if (status?.err) {
        const logs = await fetchLogs(connection, signature);
        return { ...classifyChainError(status.err, logs), signature };
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return { ok: true, signature };
      }
      if (!status) {
        if (pastLastBlock) return { ok: false, kind: "expired", signature };
        pastLastBlock = (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight;
      }
    } catch {
      // The RPC is unreachable for now. Keep asking until the deadline.
    }
    await wait(POLL_INTERVAL_MS);
  }
  return { ok: false, kind: "unconfirmed", signature };
}

/**
 * Checks the cluster, simulates, asks the wallet to sign once, sends and waits for the result.
 * Never throws: every failure comes back as a `TxOutcome`.
 */
export async function sendInstruction(params: SendParams): Promise<TxOutcome> {
  const { connection, signer, instruction } = params;

  params.onStage?.("checking");
  let latest: { blockhash: string; lastValidBlockHeight: number };
  try {
    if (!(await isExpectedCluster(connection, params.cluster))) {
      return { ok: false, kind: "wrong-cluster" };
    }
    latest = await connection.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({
      payerKey: signer.publicKey,
      recentBlockhash: latest.blockhash,
      instructions: [instruction],
    }).compileToLegacyMessage();
    const { value } = await connection.simulateTransaction(new VersionedTransaction(message), {
      sigVerify: false,
      commitment: "confirmed",
    });
    if (value.err) return classifyChainError(value.err, value.logs ?? []);
  } catch {
    return { ok: false, kind: "network" };
  }

  params.onStage?.("approving");
  let raw: Uint8Array;
  let signature: string;
  try {
    const signed = await signer.signTransaction(
      new Transaction({ feePayer: signer.publicKey, ...latest }).add(instruction),
    );
    raw = signed.serialize();
    signature = encodeBase58(signed.signature!);
  } catch (err) {
    const { code } = toWalletError(err);
    if (code === "rejected") return { ok: false, kind: "rejected" };
    return { ok: false, kind: code === "failed" ? "wallet" : "account-changed" };
  }

  params.onStage?.("confirming");
  try {
    await connection.sendRawTransaction(raw, { preflightCommitment: "confirmed" });
  } catch (err) {
    if (wasRefusedByRpc(err) && !/already been processed/i.test(errorText(err))) {
      return classifyChainError(err, errorLogs(err));
    }
    // The response was lost, so the transaction may still land. Its signature tells.
  }
  return waitForResult(params, signature, latest.lastValidBlockHeight);
}

/** Lets one submission run at a time. A second call while one is pending is refused. */
export function oneAtATime<A extends unknown[]>(
  submit: (...args: A) => Promise<TxOutcome>,
): (...args: A) => Promise<TxOutcome> {
  let pending = false;
  return async (...args) => {
    if (pending) return { ok: false, kind: "busy" };
    pending = true;
    try {
      return await submit(...args);
    } finally {
      pending = false;
    }
  };
}
