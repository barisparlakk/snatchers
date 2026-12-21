import type { PublicKey } from "@solana/web3.js";
import { SNATCHERS_PROGRAM_ID } from "./constants.js";
import { SNATCHERS_IDL } from "./idl/index.js";

export const SnatchersErrorCode = {
  TooFast: 6000,
  InWall: 6001,
  DoorLocked: 6002,
  NotInRange: 6003,
  AlreadyCarrying: 6004,
  NotOwner: 6005,
  Stunned: 6006,
  NoFreePedestal: 6007,
  InsufficientCash: 6008,
  InvalidCapacity: 6009,
  InvalidSlotDuration: 6010,
  NotInLobby: 6011,
  RoomFull: 6012,
  InvalidBase: 6013,
  BaseOccupied: 6014,
  AlreadyJoined: 6015,
  CounterOverflow: 6016,
  IncompleteDelegation: 6017,
  EmptySeat: 6018,
  InvalidValidator: 6019,
  NotEnoughPlayers: 6020,
  RoundNotRunning: 6021,
  RoundStillRunning: 6022,
  InvalidRoomAccounts: 6023,
  StaleMove: 6024,
  SlotDurationOutOfRange: 6025,
  LobbyDelegationExpired: 6026,
  LobbyAbortNotReady: 6027,
  RoundNotSettling: 6028,
  InvalidSettlementBatch: 6029,
  SettlementPending: 6030,
  BotsDisabled: 6031,
  InvalidBotAuthority: 6032,
  CrankAlreadyScheduled: 6033,
  EmptyBeltSlot: 6034,
  NotCarrying: 6035,
  InvalidPedestal: 6036,
  EmptyPedestal: 6037,
  DepositCrossingRequired: 6038,
  LockRecharging: 6039,
  SlotDurationMismatch: 6040,
  BeltFull: 6041,
  RoundNotEnded: 6042,
  InvalidCollection: 6043,
} as const;

export type SnatchersErrorName = keyof typeof SnatchersErrorCode;

export interface SnatchersErrorMeta {
  readonly code: number;
  readonly name: SnatchersErrorName;
  readonly msg: string;
}

const errorByCode = new Map<number, SnatchersErrorMeta>();
const errorByName = new Map<string, SnatchersErrorMeta>();

for (const entry of SNATCHERS_IDL.errors ?? []) {
  const meta: SnatchersErrorMeta = {
    code: entry.code,
    name: entry.name as SnatchersErrorName,
    msg: entry.msg ?? entry.name,
  };
  errorByCode.set(meta.code, meta);
  errorByName.set(meta.name, meta);
}

export const SNATCHERS_ERROR_BY_CODE: ReadonlyMap<number, SnatchersErrorMeta> = errorByCode;
export const SNATCHERS_ERROR_BY_NAME: ReadonlyMap<string, SnatchersErrorMeta> = errorByName;

export interface SnatchersErrorContext {
  signature?: string;
  logs?: string[];
  cause?: unknown;
}

/**
 * Typed error representing a custom error returned by the Snatchers onchain program.
 */
export class SnatchersProgramError extends Error {
  readonly code: number;
  readonly errorName: SnatchersErrorName;
  readonly programMessage: string;
  readonly logs?: string[];
  readonly signature?: string;

  constructor(meta: SnatchersErrorMeta, context: SnatchersErrorContext = {}) {
    super(`SnatchersError.${meta.name} (${meta.code}): ${meta.msg}`, {
      cause: context.cause,
    });
    this.name = "SnatchersProgramError";
    this.code = meta.code;
    this.errorName = meta.name;
    this.programMessage = meta.msg;
    this.logs = context.logs;
    this.signature = context.signature;
  }
}

export function isSnatchersError(
  err: unknown,
  name?: SnatchersErrorName,
): err is SnatchersProgramError {
  if (!(err instanceof SnatchersProgramError)) {
    return false;
  }
  return name === undefined || err.errorName === name;
}

export function createSnatchersErrorByCode(
  code: number,
  context?: SnatchersErrorContext,
): SnatchersProgramError | null {
  const meta = errorByCode.get(code);
  return meta ? new SnatchersProgramError(meta, context) : null;
}

export function createSnatchersErrorByName(
  name: string,
  context?: SnatchersErrorContext,
): SnatchersProgramError | null {
  const meta = errorByName.get(name);
  return meta ? new SnatchersProgramError(meta, context) : null;
}

function extractCustomCodeFromInstructionError(value: unknown): number | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const record = value as Record<string, unknown>;

  if (Array.isArray(record.InstructionError)) {
    const detail = record.InstructionError[1];
    if (detail && typeof detail === "object" && "Custom" in detail) {
      const custom = (detail as Record<string, unknown>).Custom;
      if (typeof custom === "number") {
        return custom;
      }
    }
  }

  if (typeof record.Custom === "number") {
    return record.Custom;
  }

  if ("err" in record) {
    const nested = extractCustomCodeFromInstructionError(record.err);
    if (nested !== null) {
      return nested;
    }
  }

  if ("error" in record && record.error && typeof record.error === "object") {
    const anchorErr = record.error as Record<string, unknown>;
    if (anchorErr.errorCode && typeof anchorErr.errorCode === "object") {
      const codeObj = anchorErr.errorCode as Record<string, unknown>;
      if (typeof codeObj.number === "number") {
        return codeObj.number;
      }
    }
  }

  return null;
}

function extractLogs(err: unknown, extraLogs?: string[]): string[] | undefined {
  const found: string[] = [];
  if (extraLogs && extraLogs.length > 0) {
    found.push(...extraLogs);
  }
  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    if (Array.isArray(record.logs)) {
      for (const line of record.logs) {
        if (typeof line === "string") {
          found.push(line);
        }
      }
    }
    if (Array.isArray(record.transactionLogs)) {
      for (const line of record.transactionLogs) {
        if (typeof line === "string") {
          found.push(line);
        }
      }
    }
  }
  return found.length > 0 ? found : undefined;
}

const ANCHOR_ERROR_NUMBER_RE = /Error Number:\s*(\d+)/;
const ANCHOR_ERROR_CODE_RE = /Error Code:\s*([A-Za-z0-9_]+)/;
const CUSTOM_HEX_ERROR_RE = /custom program error:\s*0x([0-9a-fA-F]+)/i;
const JSON_CUSTOM_ERROR_RE = /"Custom"\s*:\s*(\d+)/;

function matchTextForMeta(text: string): SnatchersErrorMeta | null {
  const numMatch = ANCHOR_ERROR_NUMBER_RE.exec(text);
  if (numMatch?.[1]) {
    const meta = errorByCode.get(Number.parseInt(numMatch[1], 10));
    if (meta) return meta;
  }

  const nameMatch = ANCHOR_ERROR_CODE_RE.exec(text);
  if (nameMatch?.[1]) {
    const meta = errorByName.get(nameMatch[1]);
    if (meta) return meta;
  }

  const hexMatch = CUSTOM_HEX_ERROR_RE.exec(text);
  if (hexMatch?.[1]) {
    const meta = errorByCode.get(Number.parseInt(hexMatch[1], 16));
    if (meta) return meta;
  }

  const jsonMatch = JSON_CUSTOM_ERROR_RE.exec(text);
  if (jsonMatch?.[1]) {
    const meta = errorByCode.get(Number.parseInt(jsonMatch[1], 10));
    if (meta) return meta;
  }

  return null;
}

/**
 * Decodes an Anchor, Solana RPC, `SendTransactionError`, or `TransactionError`
 * object into a typed `SnatchersProgramError`, or returns `null` if the error
 * is not a Snatchers program error.
 */
export function parseSnatchersError(
  err: unknown,
  context: { signature?: string; logs?: string[]; programId?: PublicKey } = {},
): SnatchersProgramError | null {
  if (err instanceof SnatchersProgramError) {
    return err;
  }

  const logs = extractLogs(err, context.logs);
  if (logs) {
    // Another program (for example a CPI target) can use the same Anchor code range. The first
    // "failed" line names the program where the error originated.
    const origin = originatingFailedProgram(logs);
    if (origin && origin !== (context.programId ?? SNATCHERS_PROGRAM_ID).toBase58()) {
      return null;
    }
  }
  const fullContext: SnatchersErrorContext = {
    signature: context.signature,
    logs,
    cause: err,
  };

  const directCode = extractCustomCodeFromInstructionError(err);
  if (directCode !== null) {
    const matched = createSnatchersErrorByCode(directCode, fullContext);
    if (matched) return matched;
  }

  if (logs) {
    for (const line of logs) {
      const meta = matchTextForMeta(line);
      if (meta) {
        return new SnatchersProgramError(meta, fullContext);
      }
    }
  }

  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && "message" in err && typeof err.message === "string"
          ? err.message
          : undefined;

  if (message) {
    const meta = matchTextForMeta(message);
    if (meta) {
      return new SnatchersProgramError(meta, fullContext);
    }
  }

  return null;
}

const FAILED_PROGRAM_RE = /^Program (\w{32,44}) failed: /;

function originatingFailedProgram(logs: readonly string[]): string | null {
  for (const line of logs) {
    const match = FAILED_PROGRAM_RE.exec(line);
    if (match?.[1]) return match[1];
  }
  return null;
}
