import type { ConnectionManager } from "sdk";

/** Highest transaction format the watcher asks for. ER commits already land on L1 as version 1. */
const MAX_TRANSACTION_VERSION = 1;

export interface TransactionLogs {
  readonly err: unknown;
  readonly logs: readonly string[];
}

interface RpcResponse {
  readonly error?: { readonly code?: number; readonly message?: string };
  readonly result?: {
    readonly meta?: { readonly err: unknown; readonly logMessages?: string[] | null } | null;
  } | null;
}

/** The request function behind every `Connection` method. It retries a 429 a few times. */
interface RpcClient {
  _rpcRequest(method: string, args: unknown[]): Promise<RpcResponse>;
}

/**
 * Reads the logs of one transaction, or `null` when the node does not have it. Throws on RPC errors.
 *
 * `Connection.getTransaction` cannot be used here: web3.js 1.x rejects every response with a
 * transaction version above 0, although only the logs are needed.
 */
export async function readTransactionLogs(
  connection: ConnectionManager["l1"],
  signature: string,
  commitment: "confirmed" | "finalized",
): Promise<TransactionLogs | null> {
  const response = await (connection as unknown as RpcClient)._rpcRequest("getTransaction", [
    signature,
    { commitment, encoding: "json", maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION },
  ]);
  if (response.error) {
    throw new Error(`getTransaction failed: ${response.error.message ?? "unknown RPC error"}`);
  }
  const meta = response.result?.meta;
  return meta ? { err: meta.err, logs: meta.logMessages ?? [] } : null;
}
