import type { ConnectionManager } from "sdk";

/** Highest transaction format the watcher asks for. ER commits already land on L1 as version 1. */
const MAX_TRANSACTION_VERSION = 1;

type L1Connection = ConnectionManager["l1"];
type ReadCommitment = "confirmed" | "finalized";

export interface TransactionLogs {
  readonly err: unknown;
  readonly logs: readonly string[];
}

export interface TransactionInstruction {
  readonly programId: string;
  readonly accounts: readonly string[];
  /** Base58, as the RPC returns it. */
  readonly data: string;
}

export interface TransactionDetails extends TransactionLogs {
  readonly slot: number;
  readonly feePayer: string;
  /** Top-level instructions, then the inner ones of program calls. */
  readonly instructions: readonly TransactionInstruction[];
}

interface CompiledInstruction {
  readonly programIdIndex: number;
  readonly accounts?: readonly number[];
  readonly data: string;
}

interface RpcTransaction {
  readonly slot?: number;
  readonly meta?: {
    readonly err: unknown;
    readonly logMessages?: string[] | null;
    readonly innerInstructions?: Array<{ instructions: CompiledInstruction[] }> | null;
    readonly loadedAddresses?: { writable: string[]; readonly: string[] } | null;
  } | null;
  readonly transaction?: {
    readonly message: { accountKeys: string[]; instructions: CompiledInstruction[] };
  };
}

interface RpcResponse {
  readonly error?: { readonly code?: number; readonly message?: string };
  readonly result?: RpcTransaction | null;
}

/** The request function behind every `Connection` method. It retries a 429 a few times. */
interface RpcClient {
  _rpcRequest(method: string, args: unknown[]): Promise<RpcResponse>;
}

/**
 * Reads one transaction, or `null` when the node does not have it. Throws on RPC errors.
 *
 * `Connection.getTransaction` cannot be used here: web3.js 1.x rejects every response with a
 * transaction version above 0.
 */
async function fetchTransaction(
  connection: L1Connection,
  signature: string,
  commitment: ReadCommitment,
): Promise<RpcTransaction | null> {
  const response = await (connection as unknown as RpcClient)._rpcRequest("getTransaction", [
    signature,
    { commitment, encoding: "json", maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION },
  ]);
  if (response.error) {
    throw new Error(`getTransaction failed: ${response.error.message ?? "unknown RPC error"}`);
  }
  return response.result ?? null;
}

/** Reads the logs of one transaction. */
export async function readTransactionLogs(
  connection: L1Connection,
  signature: string,
  commitment: ReadCommitment,
): Promise<TransactionLogs | null> {
  const meta = (await fetchTransaction(connection, signature, commitment))?.meta;
  return meta ? { err: meta.err, logs: meta.logMessages ?? [] } : null;
}

/** Reads the logs, the fee payer and every instruction of one transaction. */
export async function readTransaction(
  connection: L1Connection,
  signature: string,
  commitment: ReadCommitment,
): Promise<TransactionDetails | null> {
  const tx = await fetchTransaction(connection, signature, commitment);
  const feePayer = tx?.transaction?.message.accountKeys[0];
  if (!tx?.meta || !tx.transaction || feePayer === undefined) return null;

  const { message } = tx.transaction;
  // Indexes run over the static keys first, then the addresses loaded from lookup tables.
  const keys = [
    ...message.accountKeys,
    ...(tx.meta.loadedAddresses?.writable ?? []),
    ...(tx.meta.loadedAddresses?.readonly ?? []),
  ];
  const compiled = [
    ...message.instructions,
    ...(tx.meta.innerInstructions ?? []).flatMap((inner) => inner.instructions),
  ];
  return {
    slot: tx.slot ?? 0,
    err: tx.meta.err,
    logs: tx.meta.logMessages ?? [],
    feePayer,
    instructions: compiled.map((ix) => ({
      programId: keys[ix.programIdIndex] ?? "",
      accounts: (ix.accounts ?? []).map((index) => keys[index] ?? ""),
      data: ix.data,
    })),
  };
}
