import {
  PublicKey,
  SendTransactionError,
  Transaction,
  type Commitment,
  type Connection,
  type Signer,
  type TransactionInstruction,
} from "@solana/web3.js";
import { utils } from "./anchor.js";
import { SNATCHERS_PROGRAM_ID } from "./constants.js";
import type { ConnectionManager } from "./connections.js";
import { parseSnatchersError } from "./errors.js";
import { buildMovePlayerIx } from "./instructions.js";
import { findPlayerPda, resolveRoomAddress, toU64BigInt, type U64Input } from "./pda.js";
import type { TransactionSigner } from "./signer.js";

const MAX_U64 = 0xffff_ffff_ffff_ffffn;

/** The ER accepts a blockhash for at least 45 s, so a 10 s cache leaves a wide margin. */
const MOVE_BLOCKHASH_TTL_MS = 10_000;

/**
 * Tracks strictly increasing u64 `client_sequence` values per `(room, player)` pair
 * for `move_player` transactions.
 *
 * Sequences follow the clock (microsecond scale; the program accepts gaps), so a page reload or
 * bot restart continues above the values it sent earlier in the round and its moves aren't
 * rejected as `StaleMove`.
 */
export class MoveSequenceTracker {
  private readonly sequences = new Map<string, bigint>();
  private readonly queues = new Map<string, Promise<unknown>>();

  /** `minimumSequence` returns the lowest value `next` may issue right now. */
  constructor(private readonly minimumSequence: () => bigint = () => BigInt(Date.now()) * 1000n) {}

  private key(room: PublicKey, player: PublicKey): string {
    return `${room.toBase58()}:${player.toBase58()}`;
  }

  /** Returns the last issued sequence (`0n` if none issued yet). */
  peek(room: PublicKey, player: PublicKey): bigint {
    return this.sequences.get(this.key(room, player)) ?? 0n;
  }

  /** Increments and returns the next strictly increasing sequence for `(room, player)`. */
  next(room: PublicKey, player: PublicKey): bigint {
    const k = this.key(room, player);
    const current = this.sequences.get(k) ?? 0n;
    if (current >= MAX_U64) {
      throw new RangeError("Move client_sequence overflowed u64");
    }
    const floor = this.minimumSequence();
    const nextValue = floor > current ? floor : current + 1n;
    this.sequences.set(k, nextValue);
    return nextValue;
  }

  /** Runs `task` after every earlier task for the same `(room, player)` has settled. */
  runInOrder<T>(room: PublicKey, player: PublicKey, task: () => Promise<T>): Promise<T> {
    const k = this.key(room, player);
    const previous = this.queues.get(k) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(k, settled);
    void settled.then(() => {
      if (this.queues.get(k) === settled) this.queues.delete(k);
    });
    return run;
  }

  /**
   * Advances the stored sequence to at least `lastMoveSequence` (for example after
   * fetching `PlayerState.lastMoveSequence` on reconnect) without ever moving backward.
   */
  syncFromOnchain(room: PublicKey, player: PublicKey, lastMoveSequence: U64Input): bigint {
    const k = this.key(room, player);
    const incoming = toU64BigInt(lastMoveSequence);
    const current = this.sequences.get(k) ?? 0n;
    const merged = incoming > current ? incoming : current;
    this.sequences.set(k, merged);
    return merged;
  }

  /** Clears tracked sequence for a specific `(room, player)` or all tracked pairs. */
  reset(room?: PublicKey, player?: PublicKey): void {
    if (room && player) {
      this.sequences.delete(this.key(room, player));
    } else {
      this.sequences.clear();
    }
  }
}

/** Shared default tracker used by standalone `sendMove` when no custom tracker is supplied. */
export const defaultMoveSequenceTracker = new MoveSequenceTracker();

async function extractErrorLogs(
  err: unknown,
  connection: Connection,
): Promise<string[] | undefined> {
  if (err instanceof SendTransactionError) {
    if (err.logs && err.logs.length > 0) {
      return err.logs;
    }
    try {
      const fetched = await err.getLogs(connection);
      if (fetched.length > 0) {
        return fetched;
      }
    } catch {
      // Ignore secondary RPC errors while retrieving logs.
    }
  }
  return undefined;
}

export interface SendAndConfirmParams {
  /** Direct `Connection` to submit on (mutually exclusive with `connections`). */
  connection?: Connection;
  /** `ConnectionManager` for automatic RPC fallback (use with `layer`). */
  connections?: ConnectionManager;
  /** Target layer when `connections` is provided. Defaults to `"l1"`. */
  layer?: "l1" | "er";
  signer: TransactionSigner;
  instructions: TransactionInstruction | readonly TransactionInstruction[];
  additionalSigners?: readonly Signer[];
  commitment?: Commitment;
  skipPreflight?: boolean;
  maxRetries?: number;
}

interface PreparedTransaction {
  raw: Buffer | Uint8Array;
  signature: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

/** Fetches a blockhash and signs once. The signed bytes are reused for every endpoint. */
async function prepareTransaction(
  latest: { blockhash: string; lastValidBlockHeight: number },
  params: SendAndConfirmParams,
): Promise<PreparedTransaction> {
  const ixList = Array.isArray(params.instructions) ? params.instructions : [params.instructions];

  const { blockhash, lastValidBlockHeight } = latest;
  const tx = new Transaction({
    feePayer: params.signer.publicKey,
    blockhash,
    lastValidBlockHeight,
  }).add(...ixList);

  if (params.additionalSigners && params.additionalSigners.length > 0) {
    tx.partialSign(...params.additionalSigners);
  }
  const signed = await params.signer.signTransaction(tx);
  if (!signed.signature) {
    throw new Error("Signer returned an unsigned transaction");
  }
  return {
    raw: signed.serialize(),
    signature: utils.bytes.bs58.encode(signed.signature),
    blockhash,
    lastValidBlockHeight,
  };
}

/** Devnet drops some transactions, so send the same bytes again this often until they confirm. */
const REBROADCAST_MS = 2_000;

/**
 * Broadcasts already-signed bytes and confirms their signature. Sending the same bytes again, here
 * or on another endpoint, can never execute the action twice: the network deduplicates by signature.
 */
async function submitAndConfirm(
  connection: Connection,
  prepared: PreparedTransaction,
  params: SendAndConfirmParams,
): Promise<string> {
  const commitment = params.commitment ?? "confirmed";
  const { signature, blockhash, lastValidBlockHeight } = prepared;
  try {
    await connection.sendRawTransaction(prepared.raw, {
      skipPreflight: params.skipPreflight ?? false,
      preflightCommitment: commitment,
      maxRetries: params.maxRetries,
    });
  } catch (err) {
    const logs = await extractErrorLogs(err, connection);
    const parsed = parseSnatchersError(err, { logs });
    if (parsed) {
      throw parsed;
    }
    // A fallback endpoint may report the copy the primary already forwarded.
    if (!/already been processed|AlreadyProcessed/i.test(String((err as Error)?.message))) {
      throw err;
    }
  }

  const rebroadcast = setInterval(() => {
    connection
      .sendRawTransaction(prepared.raw, { skipPreflight: true, maxRetries: 0 })
      .catch(() => undefined);
  }, REBROADCAST_MS);
  const confirmation = await connection
    .confirmTransaction({ signature, blockhash, lastValidBlockHeight }, commitment)
    .finally(() => clearInterval(rebroadcast));

  if (confirmation.value.err) {
    let logs: string[] | undefined;
    try {
      const txResp = await connection.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      logs = txResp?.meta?.logMessages ?? undefined;
    } catch {
      // Best-effort log lookup; InstructionError is still parsed below.
    }
    const parsed = parseSnatchersError(confirmation.value.err, { signature, logs });
    if (parsed) {
      throw parsed;
    }
    throw new Error(`Transaction ${signature} failed: ${JSON.stringify(confirmation.value.err)}`);
  }

  return signature;
}

/**
 * Signs once, submits, and confirms a transaction for exact onchain actions.
 * With a `ConnectionManager`, RPC failures move to the next endpoint with the same signed
 * bytes, so a dropped response never causes a second, differently signed submission.
 * Decodes program failures into `SnatchersProgramError`.
 */
export async function sendAndConfirm(params: SendAndConfirmParams): Promise<string> {
  if (params.connections) {
    const layer = params.layer ?? "l1";
    const connections = params.connections;
    const withFallback = <T>(fn: (conn: Connection) => Promise<T>): Promise<T> =>
      layer === "er" ? connections.withErFallback(fn) : connections.withL1Fallback(fn);
    // Fetch the blockhash with fallback, then sign exactly once outside any retry loop so a
    // wallet rejection is never re-prompted.
    const latest = await withFallback((conn) =>
      conn.getLatestBlockhash(params.commitment ?? "confirmed"),
    );
    const prepared = await prepareTransaction(latest, params);
    return withFallback((conn) => submitAndConfirm(conn, prepared, params));
  }
  if (!params.connection) {
    throw new Error("sendAndConfirm requires either `connection` or `connections`");
  }
  const latest = await params.connection.getLatestBlockhash(params.commitment ?? "confirmed");
  const prepared = await prepareTransaction(latest, params);
  return submitAndConfirm(params.connection, prepared, params);
}

export interface SendMoveParams {
  /** Direct ER `Connection` (or pass `connections` to use `connections.er`). */
  connection?: Connection;
  connections?: ConnectionManager;
  signer: TransactionSigner;
  room: U64Input | PublicKey;
  /** Target x coordinate in arena pixels (u16). */
  x: number;
  /** Target y coordinate in arena pixels (u16). */
  y: number;
  /** PlayerState PDA. Derived from `(room, playerAuthority ?? signer.publicKey)` if omitted. */
  player?: PublicKey;
  /** Player authority pubkey when `signer` is a delegated session key. */
  playerAuthority?: PublicKey;
  /** Optional session token PDA for S-08 session keys. */
  sessionToken?: PublicKey | null;
  /** Required when stepping into an occupied rival base. */
  rivalBase?: PublicKey | null;
  /** Custom sequence tracker. Defaults to `defaultMoveSequenceTracker`. */
  sequenceTracker?: MoveSequenceTracker;
  /** Explicit sequence override. Must exceed the tracker's last issued value; advances the tracker. */
  clientSequence?: U64Input;
  /** Blockhash override. By default moves share one that is cached for 10 s per connection. */
  recentBlockhash?: string;
  commitment?: Commitment;
  maxRetries?: number;
  programId?: PublicKey;
}

export interface SendMoveResult {
  signature: string;
  clientSequence: bigint;
}

/**
 * Fire-and-forget sender for `move_player` on the Ephemeral Rollup.
 * Uses `skipPreflight: true` and an auto-incrementing per-player `u64` `client_sequence`.
 * Decodes immediate RPC rejection errors into `SnatchersProgramError`.
 */
export async function sendMove(params: SendMoveParams): Promise<SendMoveResult> {
  const connection = params.connection ?? params.connections?.er;
  if (!connection) {
    throw new Error("sendMove requires either `connection` or `connections`");
  }

  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const player =
    params.player ??
    findPlayerPda(room, params.playerAuthority ?? params.signer.publicKey, programId)[0];
  const tracker = params.sequenceTracker ?? defaultMoveSequenceTracker;

  // Sign moves one at a time and start each request before the next move signs. Two moves that
  // aren't awaited one by one still leave in sequence order. The response isn't part of the
  // queue, so a slow round trip never delays the next move.
  const { clientSequence, response } = await tracker.runInOrder(room, player, async () => {
    const blockhash =
      params.recentBlockhash ?? (await getMoveBlockhash(connection, params.commitment));

    let sequence: bigint;
    if (params.clientSequence !== undefined) {
      sequence = toU64BigInt(params.clientSequence);
      const issued = tracker.peek(room, player);
      if (sequence <= issued) {
        // The program rejects it with StaleMove once a higher sequence lands. Fail before signing.
        throw new RangeError(
          `client_sequence ${sequence} must be greater than the last issued ${issued}`,
        );
      }
      tracker.syncFromOnchain(room, player, sequence);
    } else {
      sequence = tracker.next(room, player);
    }

    const ix = buildMovePlayerIx({
      payer: params.signer.publicKey,
      room,
      player,
      x: params.x,
      y: params.y,
      clientSequence: sequence,
      sessionToken: params.sessionToken,
      rivalBase: params.rivalBase,
      programId,
    });
    const tx = new Transaction({
      feePayer: params.signer.publicKey,
      recentBlockhash: blockhash,
    }).add(ix);
    const signed = await params.signer.signTransaction(tx);
    const request = connection.sendRawTransaction(signed.serialize(), {
      skipPreflight: true,
      maxRetries: params.maxRetries ?? 0,
    });
    // The caller awaits the request below. Mark it handled until then.
    request.catch(() => undefined);
    // Wrapped in an object: returning the promise itself would make the queue wait for it.
    return { clientSequence: sequence, response: { request } };
  });

  try {
    return { signature: await response.request, clientSequence };
  } catch (err) {
    // A rejected blockhash must not be reused by the next move.
    moveBlockhashes.delete(connection);
    const logs = await extractErrorLogs(err, connection);
    const parsed = parseSnatchersError(err, { logs });
    if (parsed) {
      throw parsed;
    }
    throw err;
  }
}

const moveBlockhashes = new WeakMap<
  Connection,
  { fetchedAt: number; blockhash: Promise<string> }
>();

/** Returns a recent blockhash, shared by every move sent on `connection` within the cache window. */
function getMoveBlockhash(connection: Connection, commitment?: Commitment): Promise<string> {
  const cached = moveBlockhashes.get(connection);
  if (cached && Date.now() - cached.fetchedAt < MOVE_BLOCKHASH_TTL_MS) {
    return cached.blockhash;
  }
  const entry = {
    fetchedAt: Date.now(),
    blockhash: connection
      .getLatestBlockhash(commitment ?? "processed")
      .then((latest) => latest.blockhash),
  };
  moveBlockhashes.set(connection, entry);
  entry.blockhash.catch(() => {
    if (moveBlockhashes.get(connection) === entry) moveBlockhashes.delete(connection);
  });
  return entry.blockhash;
}
