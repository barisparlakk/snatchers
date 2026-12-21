import {
  ComputeBudgetProgram,
  PublicKey,
  type Commitment,
  type TransactionInstruction,
} from "@solana/web3.js";
import { fetchRoom, isSeatOccupied, type RoomAccount } from "./accounts.js";
import {
  DEFAULT_SETTLE_COMPUTE_UNIT_LIMIT,
  DELEGATION_PROGRAM_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  MAX_SEAT_ACCOUNTS_PER_BATCH,
  SNATCHERS_PROGRAM_ID,
} from "./constants.js";
import type { ConnectionManager } from "./connections.js";
import { buildAbortRoomIx, buildFinalizeRoomIx, buildSettleRoundIx } from "./instructions.js";
import { findBasePda, findPlayerPda, resolveRoomAddress, type U64Input } from "./pda.js";
import { parseSnatchersError, SnatchersErrorCode } from "./errors.js";
import { sendAndConfirm } from "./sender.js";
import type { TransactionSigner } from "./signer.js";

export interface DelegatedSeatAccount {
  seatIndex: number;
  kind: "player" | "base";
  pubkey: PublicKey;
}

export interface SettlementBatch {
  kind: "seats" | "room";
  playerMask: number;
  baseMask: number;
  targets: PublicKey[];
}

export interface BuildSettlementBatchesOptions {
  /**
   * Optional allowlist of accounts still owned by the delegation program on L1.
   * When omitted, every delegated seat account recorded on `room` is included.
   */
  pendingAccounts?: Iterable<PublicKey | string>;
  /**
   * Whether to append the room-only batch (`playerMask = 0, baseMask = 0, targets = [room]`).
   * Defaults to `true` when `room.delegationComplete` is true (and `roomAddress` is in
   * `pendingAccounts`, if supplied).
   */
  includeRoomBatch?: boolean;
  /** Maximum seat accounts per batch. Program enforces at most 2. */
  maxSeatAccountsPerBatch?: number;
  programId?: PublicKey;
}

/**
 * Lists every delegated seat account for a room in canonical program order:
 * ascending seat index, player before base.
 */
export function getDelegatedSeatAccounts(
  roomAddress: PublicKey,
  room: RoomAccount,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): DelegatedSeatAccount[] {
  const accounts: DelegatedSeatAccount[] = [];
  for (let seatIndex = 0; seatIndex < room.players.length; seatIndex++) {
    const authority = room.players[seatIndex];
    const bit = 1 << seatIndex;

    if ((room.delegatedPlayers & bit) !== 0 && authority && isSeatOccupied(authority)) {
      accounts.push({
        seatIndex,
        kind: "player",
        pubkey: findPlayerPda(roomAddress, authority, programId)[0],
      });
    }
    if ((room.delegatedBases & bit) !== 0) {
      accounts.push({
        seatIndex,
        kind: "base",
        pubkey: findBasePda(roomAddress, seatIndex, programId)[0],
      });
    }
  }
  return accounts;
}

function toBase58Set(items?: Iterable<PublicKey | string>): Set<string> | null {
  if (!items) return null;
  const set = new Set<string>();
  for (const item of items) {
    set.add(typeof item === "string" ? item : item.toBase58());
  }
  return set;
}

/**
 * Builds `settle_round` / `abort_room` batches matching the onchain constraints:
 * - At most 2 seat accounts per batch
 * - Ascending seat index, player before base within each seat
 * - Room-only batch has `playerMask = 0`, `baseMask = 0`, and `[roomAddress]` as the only target
 */
export function buildSettlementBatches(
  roomAddress: PublicKey,
  room: RoomAccount,
  options: BuildSettlementBatchesOptions = {},
): SettlementBatch[] {
  const programId = options.programId ?? SNATCHERS_PROGRAM_ID;
  const maxPerBatch = options.maxSeatAccountsPerBatch ?? MAX_SEAT_ACCOUNTS_PER_BATCH;
  if (
    !Number.isInteger(maxPerBatch) ||
    maxPerBatch < 1 ||
    maxPerBatch > MAX_SEAT_ACCOUNTS_PER_BATCH
  ) {
    throw new RangeError(
      `maxSeatAccountsPerBatch must be between 1 and ${MAX_SEAT_ACCOUNTS_PER_BATCH}, got ${String(maxPerBatch)}`,
    );
  }

  const pending = toBase58Set(options.pendingAccounts);
  const seatAccounts = getDelegatedSeatAccounts(roomAddress, room, programId).filter(
    (entry) => !pending || pending.has(entry.pubkey.toBase58()),
  );

  const batches: SettlementBatch[] = [];
  for (let i = 0; i < seatAccounts.length; i += maxPerBatch) {
    const chunk = seatAccounts.slice(i, i + maxPerBatch);
    let playerMask = 0;
    let baseMask = 0;
    const targets: PublicKey[] = [];

    for (const item of chunk) {
      const bit = 1 << item.seatIndex;
      if (item.kind === "player") {
        playerMask |= bit;
      } else {
        baseMask |= bit;
      }
      targets.push(item.pubkey);
    }

    batches.push({
      kind: "seats",
      playerMask,
      baseMask,
      targets,
    });
  }

  const roomPending = !pending || pending.has(roomAddress.toBase58());
  const shouldIncludeRoom = options.includeRoomBatch ?? (room.delegationComplete && roomPending);
  if (shouldIncludeRoom) {
    batches.push({
      kind: "room",
      playerMask: 0,
      baseMask: 0,
      targets: [roomAddress],
    });
  }

  return batches;
}

export interface BuildReleaseBatchInstructionsParams {
  payer: PublicKey;
  roomAddress: PublicKey;
  room: RoomAccount;
  pendingAccounts?: Iterable<PublicKey | string>;
  includeRoomBatch?: boolean;
  computeUnitLimit?: number | null;
  magicProgram?: PublicKey;
  magicContext?: PublicKey;
  programId?: PublicKey;
}

export interface ReleaseBatchInstructionSet {
  batch: SettlementBatch;
  instructions: TransactionInstruction[];
}

function buildReleaseBatchInstructions(
  mode: "settle" | "abort",
  params: BuildReleaseBatchInstructionsParams,
): ReleaseBatchInstructionSet[] {
  const batches = buildSettlementBatches(params.roomAddress, params.room, {
    pendingAccounts: params.pendingAccounts,
    includeRoomBatch: params.includeRoomBatch,
    programId: params.programId,
  });

  const cuLimit =
    params.computeUnitLimit === undefined
      ? DEFAULT_SETTLE_COMPUTE_UNIT_LIMIT
      : params.computeUnitLimit;

  return batches.map((batch) => {
    const releaseIx =
      mode === "settle"
        ? buildSettleRoundIx({
            payer: params.payer,
            room: params.roomAddress,
            playerMask: batch.playerMask,
            baseMask: batch.baseMask,
            targets: batch.targets,
            magicProgram: params.magicProgram,
            magicContext: params.magicContext,
            programId: params.programId,
          })
        : buildAbortRoomIx({
            payer: params.payer,
            room: params.roomAddress,
            playerMask: batch.playerMask,
            baseMask: batch.baseMask,
            targets: batch.targets,
            magicProgram: params.magicProgram,
            magicContext: params.magicContext,
            programId: params.programId,
          });

    const instructions: TransactionInstruction[] = [];
    if (cuLimit !== null) {
      instructions.push(ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }));
    }
    instructions.push(releaseIx);
    return { batch, instructions };
  });
}

/**
 * Builds the sequence of `settle_round` batch instruction sets (prefixed with a compute
 * budget limit of 600,000 CUs by default) for every pending seat batch and the room batch.
 */
export function buildSettleRoundBatchInstructions(
  params: BuildReleaseBatchInstructionsParams,
): ReleaseBatchInstructionSet[] {
  return buildReleaseBatchInstructions("settle", params);
}

/**
 * Builds the sequence of `abort_room` batch instruction sets for lobby recovery.
 */
export function buildAbortRoomBatchInstructions(
  params: BuildReleaseBatchInstructionsParams,
): ReleaseBatchInstructionSet[] {
  return buildReleaseBatchInstructions("abort", params);
}

/**
 * Builds the L1 `finalize_room` instruction with all delegated seat accounts in
 * canonical order (ascending seat index, player before base), read-only.
 */
export function buildFinalizeRoomInstruction(params: {
  roomAddress: PublicKey;
  room: RoomAccount;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const seatAccounts = getDelegatedSeatAccounts(params.roomAddress, params.room, programId).map(
    (entry) => entry.pubkey,
  );
  return buildFinalizeRoomIx({
    creator: params.room.creator,
    room: params.roomAddress,
    seatAccounts,
    programId,
  });
}

export interface SettleRoundParams {
  connections: ConnectionManager;
  signer: TransactionSigner;
  room: U64Input | PublicKey;
  /** Optional pre-fetched `RoomAccount` (fetched from ER, then L1 if omitted). */
  roomAccount?: RoomAccount;
  /** Compute unit limit per ER batch transaction. Defaults to `600_000`. Set `null` to omit. */
  computeUnitLimit?: number | null;
  /** Skip polling L1 ownership and `finalize_room` (only submit ER batches once). */
  waitForL1?: boolean;
  /** Skip submitting L1 `finalize_room` after accounts return to L1. */
  skipFinalize?: boolean;
  /** Polling interval in ms while waiting for L1 ownership return. Defaults to `250`. */
  pollIntervalMs?: number;
  /** Minimum delay in ms between re-submitting still-delegated batches. Defaults to `8_000`. */
  retryIntervalMs?: number;
  /** Maximum time in ms per L1 ownership phase (seats, then room). Defaults to `75_000`. */
  timeoutMs?: number;
  commitment?: Commitment;
  magicProgram?: PublicKey;
  magicContext?: PublicKey;
  delegationProgram?: PublicKey;
  programId?: PublicKey;
}

export interface SettleRoundResult {
  roomAddress: PublicKey;
  batches: SettlementBatch[];
  seatSignatures: string[];
  roomSignatures: string[];
  finalizeSignature?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Retrying cannot fix these: the room is in the wrong phase, or the user cancelled signing.
// Other failures, such as a duplicate intent the ER rejects while an earlier one is in flight,
// are retried after rechecking L1 ownership.
const DETERMINISTIC_RELEASE_CODES: ReadonlySet<number> = new Set([
  SnatchersErrorCode.LobbyAbortNotReady,
  SnatchersErrorCode.RoundNotSettling,
]);

function isDeterministicReleaseFailure(err: unknown): boolean {
  const parsed = parseSnatchersError(err);
  if (parsed && DETERMINISTIC_RELEASE_CODES.has(parsed.code)) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /user rejected|rejected the request|denied|cancell?ed/i.test(message);
}

async function runReleaseFlow(
  mode: "settle" | "abort",
  params: SettleRoundParams,
): Promise<SettleRoundResult> {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const delegationProgram = params.delegationProgram ?? DELEGATION_PROGRAM_ID;
  const magicProgram = params.magicProgram ?? MAGIC_PROGRAM_ID;
  const magicContext = params.magicContext ?? MAGIC_CONTEXT_ID;
  const commitment = params.commitment ?? params.connections.commitment;
  const roomAddress = resolveRoomAddress(params.room, programId);

  let roomAccount = params.roomAccount;
  if (!roomAccount) {
    roomAccount =
      (await params.connections.withErFallback((conn) =>
        fetchRoom(conn, roomAddress, { commitment, programId }),
      )) ??
      (await params.connections.withL1Fallback((conn) =>
        fetchRoom(conn, roomAddress, { commitment, programId }),
      )) ??
      undefined;
  }
  if (!roomAccount) {
    throw new Error(`Room account ${roomAddress.toBase58()} not found on ER or L1`);
  }

  const allBatches = buildSettlementBatches(roomAddress, roomAccount, { programId });
  const seatPubkeys = getDelegatedSeatAccounts(roomAddress, roomAccount, programId).map(
    (entry) => entry.pubkey,
  );
  const seatSignatures: string[] = [];
  const roomSignatures: string[] = [];

  let lastReleaseError: unknown;
  const submitBatchSets = async (
    sets: ReleaseBatchInstructionSet[],
    signaturesOut: string[],
    ignoreErrors: boolean,
  ): Promise<void> => {
    for (const set of sets) {
      try {
        const sig = await sendAndConfirm({
          connections: params.connections,
          layer: "er",
          signer: params.signer,
          instructions: set.instructions,
          commitment,
        });
        signaturesOut.push(sig);
      } catch (err) {
        if (!ignoreErrors || isDeterministicReleaseFailure(err)) {
          throw err;
        }
        lastReleaseError = err;
      }
    }
  };

  if (params.waitForL1 === false) {
    const sets = buildReleaseBatchInstructions(mode, {
      payer: params.signer.publicKey,
      roomAddress,
      room: roomAccount,
      computeUnitLimit: params.computeUnitLimit,
      magicProgram,
      magicContext,
      programId,
    });
    for (const set of sets) {
      const targetOut = set.batch.kind === "seats" ? seatSignatures : roomSignatures;
      await submitBatchSets([set], targetOut, false);
    }
    return {
      roomAddress,
      batches: allBatches,
      seatSignatures,
      roomSignatures,
    };
  }

  const pollIntervalMs = params.pollIntervalMs ?? 250;
  const retryIntervalMs = params.retryIntervalMs ?? 8_000;
  const timeoutMs = params.timeoutMs ?? 75_000;

  const waitAndRelease = async (
    label: string,
    targets: readonly PublicKey[],
    includeRoomBatch: boolean,
    signaturesOut: string[],
  ): Promise<void> => {
    if (targets.length === 0) return;

    const deadline = Date.now() + timeoutMs;
    let nextAttempt = 0;
    lastReleaseError = undefined;

    while (Date.now() < deadline) {
      const infos = await params.connections.withL1Fallback((conn) =>
        conn.getMultipleAccountsInfo([...targets], commitment),
      );
      const pending: PublicKey[] = [];
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i]!;
        const info = infos[i];
        if (!info) {
          throw new Error(`L1 account missing during ${label}: ${target.toBase58()}`);
        }
        if (info.owner.equals(delegationProgram)) {
          pending.push(target);
        } else if (!info.owner.equals(programId)) {
          throw new Error(
            `Unexpected L1 owner ${info.owner.toBase58()} for ${target.toBase58()} during ${label}`,
          );
        }
      }

      if (pending.length === 0) {
        return;
      }

      if (Date.now() >= nextAttempt) {
        const sets = buildReleaseBatchInstructions(mode, {
          payer: params.signer.publicKey,
          roomAddress,
          room: roomAccount,
          pendingAccounts: pending,
          includeRoomBatch,
          computeUnitLimit: params.computeUnitLimit,
          magicProgram,
          magicContext,
          programId,
        });
        await submitBatchSets(sets, signaturesOut, true);
        nextAttempt = Date.now() + retryIntervalMs;
      }

      await sleep(pollIntervalMs);
    }

    throw new Error(`Timed out waiting for ${label} on L1 after ${timeoutMs}ms`, {
      cause: lastReleaseError,
    });
  };

  await waitAndRelease("L1 seat ownership", seatPubkeys, false, seatSignatures);

  if (roomAccount.delegationComplete) {
    await waitAndRelease("L1 room ownership", [roomAddress], true, roomSignatures);
  }

  let finalizeSignature: string | undefined;
  if (!params.skipFinalize) {
    const finalizeIx = buildFinalizeRoomInstruction({
      roomAddress,
      room: roomAccount,
      programId,
    });
    finalizeSignature = await sendAndConfirm({
      connections: params.connections,
      layer: "l1",
      signer: params.signer,
      instructions: finalizeIx,
      commitment,
    });
  }

  return {
    roomAddress,
    batches: allBatches,
    seatSignatures,
    roomSignatures,
    finalizeSignature,
  };
}

/**
 * High-level settlement orchestrator: submits batched `settle_round` transactions
 * on the ER (at most 2 seat accounts per batch, then the room alone), polls L1
 * until ownership returns, and submits `finalize_room` on L1.
 */
export function settleRound(params: SettleRoundParams): Promise<SettleRoundResult> {
  return runReleaseFlow("settle", params);
}

/**
 * High-level lobby recovery orchestrator: submits batched `abort_room` transactions
 * on the ER after the 120s delegation timeout, waits for L1 ownership return, and
 * closes the lobby with `finalize_room` on L1.
 */
export function abortRoom(params: SettleRoundParams): Promise<SettleRoundResult> {
  return runReleaseFlow("abort", params);
}
