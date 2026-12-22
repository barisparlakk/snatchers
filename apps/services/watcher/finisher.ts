import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@solana/web3.js";
import {
  DELEGATION_PROGRAM_ID,
  buildEndRoundIx,
  buildFinalizeRoomInstruction,
  createKeypairSigner,
  decodeRoom,
  getRoomStateName,
  getSeatAccounts,
  sendAndConfirm,
  settleRound,
  type ConnectionManager,
  type RoomAccount,
  type TransactionSigner,
} from "sdk";
import { DEFAULT_FINISH_GRACE_MS, toSdkPublicKey, type SdkPublicKey } from "./config.js";
import type { WatcherMetrics } from "./health.js";
import { formatError, type Logger } from "./logger.js";

export const DEFAULT_FINISH_POLL_MS = 10_000;
export const DEFAULT_MAX_FINISH_ATTEMPTS = 5;
export const DEFAULT_FINISH_RETRY_BASE_MS = 30_000;
/** How often a settlement checks what has arrived on L1. */
export const DEFAULT_FINISH_SETTLE_POLL_MS = 1_000;
/** Above the time `settleRound` may take on its own: 75 s for the seats and 75 s for the room. */
export const DEFAULT_FINISH_ATTEMPT_TIMEOUT_MS = 180_000;
/** The fee payer has to stay rent-exempt (890,880 lamports) after paying the fees. */
export const MIN_FINISHER_LAMPORTS = 1_000_000;

/** `end_round` with six stolen carries and a scheduled crank needs more than the default 200,000. */
const END_ROUND_COMPUTE_UNITS = 600_000;

type Instruction = ReturnType<typeof buildEndRoundIx>;

/** A round that started and, as far as the watcher saw, has not ended on L1. */
export interface UnfinishedRound {
  readonly roomId: bigint;
  readonly roomAddress: SdkPublicKey;
  readonly endSlot: bigint;
  readonly msPerSlot: number;
}

export interface RoundFinisherOptions {
  /** Not the tracker's connections, so that a slow transaction never touches its subscriptions. */
  readonly connections: ConnectionManager;
  readonly signer: TransactionSigner;
  /** The rounds to look after, the most urgent first. */
  readonly getUnfinishedRounds: () => readonly UnfinishedRound[];
  readonly programId: SdkPublicKey;
  readonly logger: Logger;
  readonly metrics?: WatcherMetrics;
  readonly graceMs?: number;
  readonly pollMs?: number;
  readonly maxAttempts?: number;
  readonly retryBaseMs?: number;
  readonly attemptTimeoutMs?: number;
  readonly settlePollMs?: number;
  readonly now?: () => number;
}

interface RoundProgress {
  failures: number;
  nextAttemptAtMs: number;
  /** Finished, impossible to finish, or given up. Left alone until a restart. */
  closed: boolean;
}

interface FinishSignatures {
  endRound?: string;
  settle?: string[];
  finalize?: string;
}

/** The room account cannot be read with the current layout, so no retry can help. */
class UndecodableRoomError extends Error {}

/**
 * Reads the signer from `WATCHER_FINISHER_SECRET_KEY`, a JSON array of 64 bytes like the faucet's
 * key. The thrown errors never contain any part of it.
 */
export async function loadFinisherSigner(raw: string): Promise<TransactionSigner> {
  let bytes: unknown;
  try {
    bytes = JSON.parse(raw);
  } catch {
    throw new Error("WATCHER_FINISHER_SECRET_KEY is not valid JSON");
  }
  if (
    !Array.isArray(bytes) ||
    bytes.length !== 64 ||
    !bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  ) {
    throw new Error("WATCHER_FINISHER_SECRET_KEY must be a JSON array of 64 bytes (0-255)");
  }
  const secretKey = Uint8Array.from(bytes as number[]);
  try {
    await Keypair.fromSecretKey(secretKey);
  } catch {
    throw new Error("WATCHER_FINISHER_SECRET_KEY is not a valid secret key");
  }
  // The SDK uses another web3.js version, whose signing only needs these two fields.
  const keypair = { publicKey: toSdkPublicKey(secretKey.slice(32)), secretKey };
  return createKeypairSigner(keypair as Parameters<typeof createKeypairSigner>[0]);
}

function computeUnitLimit(units: number): Instruction {
  const data = Buffer.alloc(5);
  data.writeUInt8(2, 0);
  data.writeUInt32LE(units, 1);
  return {
    programId: toSdkPublicKey("ComputeBudget111111111111111111111111111111"),
    keys: [],
    data,
  };
}

/** The SDK calls cannot be cancelled, so every chain call of an attempt ends with its signal. */
function withSignal(connections: ConnectionManager, signal: AbortSignal): ConnectionManager {
  const guard = async <T>(run: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason as Error);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([run(), aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort!);
    }
  };
  const guarded: Pick<ConnectionManager, "withL1Fallback" | "withErFallback"> = {
    withL1Fallback: (fn) => guard(() => connections.withL1Fallback(fn)),
    withErFallback: (fn) => guard(() => connections.withErFallback(fn)),
  };
  return Object.assign(Object.create(connections) as ConnectionManager, guarded);
}

/** `settleRound` puts the reason the ER gave into the cause of its timeout. */
function describeError(err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  return cause instanceof Error ? `${formatError(err)}: ${formatError(cause)}` : formatError(err);
}

/**
 * Finishes rounds that every page left behind: `end_round` and `settle_round` on the ER, then
 * `finalize_room` on L1. Anyone may send these. The pages in the room do the same at the bell, so
 * the finisher waits `graceMs` after the end slot, and counts a step that somebody else already did
 * as done.
 */
export class RoundFinisher {
  private readonly options: RoundFinisherOptions;
  private readonly graceMs: number;
  private readonly pollMs: number;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly attemptTimeoutMs: number;
  private readonly settlePollMs: number;
  private readonly now: () => number;

  private readonly progress = new Map<bigint, RoundProgress>();
  private readonly stopController = new AbortController();
  private loop: Promise<void> | null = null;
  private lowBalance = false;

  constructor(options: RoundFinisherOptions) {
    this.options = options;
    this.graceMs = options.graceMs ?? DEFAULT_FINISH_GRACE_MS;
    this.pollMs = options.pollMs ?? DEFAULT_FINISH_POLL_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_FINISH_ATTEMPTS;
    this.retryBaseMs = options.retryBaseMs ?? DEFAULT_FINISH_RETRY_BASE_MS;
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_FINISH_ATTEMPT_TIMEOUT_MS;
    this.settlePollMs = options.settlePollMs ?? DEFAULT_FINISH_SETTLE_POLL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** Works through the rounds in the background, one at a time. */
  start(): void {
    this.loop ??= this.run();
  }

  /** Cancels the running attempt. Every step can be repeated, so the next start picks it up. */
  async stop(): Promise<void> {
    this.stopController.abort(new Error("The finisher was cancelled"));
    await this.loop;
  }

  private async run(): Promise<void> {
    const { signal } = this.stopController;
    while (!signal.aborted) {
      try {
        await this.runOnce();
      } catch (err) {
        // No room was tried, so this uses up nobody's attempts.
        if (signal.aborted) return;
        this.options.logger.warn({ event: "watcher_finisher_pass_failed", error: describeError(err) });
      }
      await sleep(this.pollMs, undefined, { signal }).catch(() => undefined);
    }
  }

  /** Exposed for tests: finishes the first round that is due. Returns its id, or null if none is. */
  async runOnce(): Promise<bigint | null> {
    const nowMs = this.now();
    const waiting = this.options.getUnfinishedRounds().filter(({ roomId }) => {
      const progress = this.progress.get(roomId);
      return !progress || (!progress.closed && nowMs >= progress.nextAttemptAtMs);
    });
    if (waiting.length === 0) return null;

    const signal = AbortSignal.any([
      this.stopController.signal,
      AbortSignal.timeout(this.attemptTimeoutMs),
    ]);
    const connections = withSignal(this.options.connections, signal);
    const erSlot = BigInt(
      await connections.withErFallback((conn) => conn.getSlot(connections.commitment)),
    );
    const round = waiting.find(
      ({ endSlot, msPerSlot }) => Number(erSlot - endSlot) * msPerSlot >= this.graceMs,
    );
    if (!round || !(await this.canPay(connections))) return null;

    await this.attempt(round, connections);
    return round.roomId;
  }

  /** An empty wallet is one problem to fix, not a failure of every room. */
  private async canPay(connections: ConnectionManager): Promise<boolean> {
    const payer = this.options.signer.publicKey;
    const lamports = await connections.withL1Fallback((conn) => conn.getBalance(payer));
    const lowBalance = lamports < MIN_FINISHER_LAMPORTS;
    if (lowBalance && !this.lowBalance) {
      this.options.logger.error({
        event: "watcher_finisher_low_balance",
        payer: payer.toBase58(),
        lamports,
        neededLamports: MIN_FINISHER_LAMPORTS,
      });
    }
    this.lowBalance = lowBalance;
    return !lowBalance;
  }

  private async attempt(round: UnfinishedRound, connections: ConnectionManager): Promise<void> {
    const { logger, metrics } = this.options;
    const roomId = round.roomId.toString(10);
    const progress = this.progress.get(round.roomId) ?? {
      failures: 0,
      nextAttemptAtMs: 0,
      closed: false,
    };
    this.progress.set(round.roomId, progress);

    const signatures: FinishSignatures = {};
    try {
      const byUs = await this.finish(round, connections, signatures);
      progress.closed = true;
      if (byUs) metrics?.recordRoundFinished();
      const event = byUs ? "watcher_round_finished" : "watcher_round_finished_by_others";
      logger.info({ event, roomId, ...signatures });
    } catch (err) {
      if (this.stopController.signal.aborted) return;
      if (err instanceof UndecodableRoomError) {
        progress.closed = true;
        logger.warn({ event: "watcher_finish_skipped", roomId, error: describeError(err) });
        return;
      }
      metrics?.recordFinishError();
      progress.failures += 1;
      progress.closed = progress.failures >= this.maxAttempts;
      const delayMs = this.retryBaseMs * 2 ** (progress.failures - 1);
      progress.nextAttemptAtMs = this.now() + delayMs;
      logger.warn({
        event: progress.closed ? "watcher_finish_given_up" : "watcher_finish_failed",
        roomId,
        attempt: progress.failures,
        maxAttempts: this.maxAttempts,
        ...(progress.closed ? {} : { retryInMs: delayMs }),
        ...signatures,
        error: describeError(err),
      });
    }
  }

  /**
   * Takes the room from wherever it is to `Ended` on L1. Returns whether this finisher did the last
   * step. A failed step only counts when the room did not move on without it.
   */
  private async finish(
    round: UnfinishedRound,
    connections: ConnectionManager,
    signatures: FinishSignatures,
  ): Promise<boolean> {
    const { signer, programId } = this.options;
    const { commitment } = connections;
    const { roomAddress } = round;
    const readRoom = () => this.readUnendedRoom(roomAddress, connections);

    let room = await readRoom();
    if (!room) return false;

    if (getRoomStateName(room.state) === "running") {
      const endRound = buildEndRoundIx({
        payer: signer.publicKey,
        room: roomAddress,
        seatAccounts: getSeatAccounts(roomAddress, room, programId),
        crankScheduled: room.crankScheduled,
        programId,
      });
      let failure: unknown;
      try {
        signatures.endRound = await sendAndConfirm({
          connections,
          layer: "er",
          signer,
          instructions: [computeUnitLimit(END_ROUND_COMPUTE_UNITS), endRound],
          commitment,
        });
      } catch (err) {
        failure = err;
      }
      const next = await readRoom().catch((err: unknown) => {
        throw failure ?? err;
      });
      if (!next) return false;
      if (failure !== undefined && getRoomStateName(next.state) === "running") throw failure;
      room = next;
    }

    const state = getRoomStateName(room.state);
    if (state !== "settling") throw new Error(`Expected a settling room, but it is ${state}`);

    try {
      // Sends only what is still delegated, so it also completes a settlement somebody left halfway.
      const settled = await settleRound({
        connections,
        signer,
        room: roomAddress,
        roomAccount: room,
        skipFinalize: true,
        pollIntervalMs: this.settlePollMs,
        commitment,
        programId,
      });
      signatures.settle = [...settled.seatSignatures, ...settled.roomSignatures];
      const returned = await readRoom();
      if (!returned) return false;
      signatures.finalize = await sendAndConfirm({
        connections,
        layer: "l1",
        signer,
        instructions: buildFinalizeRoomInstruction({ roomAddress, room: returned, programId }),
        commitment,
      });
      return true;
    } catch (err) {
      if ((await readRoom().catch(() => room)) === null) return false;
      throw err;
    }
  }

  /** Reads the room from the layer that owns it. Null once it has ended on L1. */
  private async readUnendedRoom(
    roomAddress: SdkPublicKey,
    connections: ConnectionManager,
  ): Promise<RoomAccount | null> {
    const { commitment } = connections;
    let info = await connections.withL1Fallback((conn) =>
      conn.getAccountInfo(roomAddress, commitment),
    );
    if (info?.owner.equals(DELEGATION_PROGRAM_ID)) {
      info = await connections.withErFallback((conn) =>
        conn.getAccountInfo(roomAddress, commitment),
      );
      if (info?.owner.equals(DELEGATION_PROGRAM_ID)) {
        throw new Error("The ER released the room, but it has not arrived on L1");
      }
    }
    // A started room is never closed, so a missing one is a node that lags behind.
    if (!info) throw new Error("The room account was not found");

    let room: RoomAccount;
    try {
      room = decodeRoom(info.data);
    } catch (err) {
      throw new UndecodableRoomError(formatError(err));
    }
    const state = getRoomStateName(room.state);
    return state === "ended" || state === "settled" ? null : room;
  }
}
