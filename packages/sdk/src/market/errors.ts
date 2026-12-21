import type { PublicKey } from "@solana/web3.js";
import { SnatchersProgramError } from "../errors.js";
import { SNATCHERS_MARKET_PROGRAM_ID } from "./constants.js";
import { SNATCHERS_MARKET_IDL } from "./idl/index.js";

export const MarketErrorCode = {
  InvalidPrice: 6000,
  InvalidAsset: 6001,
  InvalidCollection: 6002,
  NotAssetOwner: 6003,
  AssetNotInCollection: 6004,
  BuyerIsSeller: 6005,
  UnauthorizedSeller: 6006,
  InvalidSeller: 6007,
  AssetNotEscrowed: 6008,
  PriceMismatch: 6009,
} as const;

export type MarketErrorName = keyof typeof MarketErrorCode;

export interface MarketErrorMeta {
  readonly code: number;
  readonly name: MarketErrorName;
  readonly msg: string;
}

const errorByCode = new Map<number, MarketErrorMeta>();
const errorByName = new Map<string, MarketErrorMeta>();

for (const entry of SNATCHERS_MARKET_IDL.errors ?? []) {
  const meta: MarketErrorMeta = {
    code: entry.code,
    name: entry.name as MarketErrorName,
    msg: entry.msg ?? entry.name,
  };
  errorByCode.set(meta.code, meta);
  errorByName.set(meta.name, meta);
}

export const MARKET_ERROR_BY_CODE: ReadonlyMap<number, MarketErrorMeta> = errorByCode;
export const MARKET_ERROR_BY_NAME: ReadonlyMap<string, MarketErrorMeta> = errorByName;

export interface MarketErrorContext {
  signature?: string;
  logs?: string[];
  cause?: unknown;
}

/**
 * Typed error representing a custom error returned by the `snatchers-market` onchain program.
 */
export class MarketProgramError extends Error {
  readonly code: number;
  readonly errorName: MarketErrorName;
  readonly programMessage: string;
  readonly logs?: string[];
  readonly signature?: string;

  constructor(meta: MarketErrorMeta, context: MarketErrorContext = {}) {
    super(`MarketError.${meta.name} (${meta.code}): ${meta.msg}`, {
      cause: context.cause,
    });
    this.name = "MarketProgramError";
    this.code = meta.code;
    this.errorName = meta.name;
    this.programMessage = meta.msg;
    this.logs = context.logs;
    this.signature = context.signature;
  }
}

export function isMarketError(
  err: unknown,
  name?: MarketErrorName,
): err is MarketProgramError {
  if (!(err instanceof MarketProgramError)) {
    return false;
  }
  return name === undefined || err.errorName === name;
}

export function createMarketErrorByCode(
  code: number,
  context?: MarketErrorContext,
): MarketProgramError | null {
  const meta = errorByCode.get(code);
  return meta ? new MarketProgramError(meta, context) : null;
}

export function createMarketErrorByName(
  name: string,
  context?: MarketErrorContext,
): MarketProgramError | null {
  const meta = errorByName.get(name);
  return meta ? new MarketProgramError(meta, context) : null;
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
      if (typeof codeObj.code === "string" && !errorByName.has(codeObj.code)) {
        return null;
      }
      if (typeof codeObj.number === "number") {
        if (typeof codeObj.code === "string") {
          const expected = errorByName.get(codeObj.code);
          if (!expected || expected.code !== codeObj.number) {
            return null;
          }
        }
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

function matchTextForMeta(text: string): MarketErrorMeta | null {
  const nameMatch = ANCHOR_ERROR_CODE_RE.exec(text);
  const numMatch = ANCHOR_ERROR_NUMBER_RE.exec(text);

  // If Anchor printed an error name, it must belong to snatchers-market (and match any printed number).
  if (nameMatch?.[1]) {
    const byName = errorByName.get(nameMatch[1]);
    if (!byName) {
      return null;
    }
    if (numMatch?.[1] && Number.parseInt(numMatch[1], 10) !== byName.code) {
      return null;
    }
    return byName;
  }

  if (numMatch?.[1]) {
    const meta = errorByCode.get(Number.parseInt(numMatch[1], 10));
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

const INVOKE_PROGRAM_RE = /^Program (\w{32,44}) invoke \[\d+\]/;
const SUCCESS_PROGRAM_RE = /^Program (\w{32,44}) success$/;
const FAILED_PROGRAM_RE = /^Program (\w{32,44}) failed: /;

/**
 * Returns the program ID responsible for an error in Solana execution logs:
 * - First, the program named on the first `Program <id> failed: ...` line (the CPI origin).
 * - Otherwise, if logs include `invoke` frames without a `failed:` line, the currently active
 *   (or last invoked) program on the call stack.
 * - Returns `null` if no program frame appears in the logs.
 */
function originatingProgramFromLogs(logs: readonly string[]): string | null {
  const stack: string[] = [];
  let lastInvoked: string | null = null;

  for (const line of logs) {
    const failed = FAILED_PROGRAM_RE.exec(line);
    if (failed?.[1]) {
      return failed[1];
    }
    const invoked = INVOKE_PROGRAM_RE.exec(line);
    if (invoked?.[1]) {
      stack.push(invoked[1]);
      lastInvoked = invoked[1];
      continue;
    }
    const succeeded = SUCCESS_PROGRAM_RE.exec(line);
    if (succeeded?.[1] && stack.length > 0 && stack[stack.length - 1] === succeeded[1]) {
      stack.pop();
    }
  }

  return stack.length > 0 ? (stack[stack.length - 1] ?? null) : lastInvoked;
}

function extractExplicitProgramId(err: unknown): string | null {
  if (!err || typeof err !== "object") {
    return null;
  }
  const record = err as Record<string, unknown>;
  for (const key of ["program", "programId"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
    if (value && typeof value === "object" && "toBase58" in value) {
      const fn = (value as { toBase58?: unknown }).toBase58;
      if (typeof fn === "function") {
        return String(fn.call(value));
      }
    }
  }
  return null;
}

/**
 * Decodes an Anchor, Solana RPC, `SendTransactionError`, or `TransactionError`
 * object into a typed `MarketProgramError`, or returns `null` if the error
 * did not originate from `snatchers-market`.
 *
 * Because `snatchers-market` error codes overlap with the main `snatchers` program
 * (both start at 6000), logs are inspected for the originating program ID so errors
 * from `snatchers`, `mpl-core`, or any other program are never mislabeled.
 */
export function parseMarketError(
  err: unknown,
  context: { signature?: string; logs?: string[]; programId?: PublicKey } = {},
): MarketProgramError | null {
  if (err instanceof MarketProgramError) {
    return err;
  }
  if (err instanceof SnatchersProgramError) {
    return null;
  }

  const expectedProgramId = (context.programId ?? SNATCHERS_MARKET_PROGRAM_ID).toBase58();

  const explicitProgram = extractExplicitProgramId(err);
  if (explicitProgram && explicitProgram !== expectedProgramId) {
    return null;
  }

  const logs = extractLogs(err, context.logs);
  if (logs) {
    const origin = originatingProgramFromLogs(logs);
    if (origin && origin !== expectedProgramId) {
      return null;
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

  if (!logs && message) {
    const messageOrigin = originatingProgramFromLogs(message.split(/\r?\n/));
    if (messageOrigin && messageOrigin !== expectedProgramId) {
      return null;
    }
  }

  const fullContext: MarketErrorContext = {
    signature: context.signature,
    logs,
    cause: err,
  };

  if (logs) {
    for (const line of logs) {
      const nameMatch = ANCHOR_ERROR_CODE_RE.exec(line);
      if (nameMatch?.[1] && !errorByName.has(nameMatch[1])) {
        // Anchor reported a named error from another program (e.g. SnatchersError.TooFast).
        return null;
      }
    }
  }

  if (message) {
    const nameMatch = ANCHOR_ERROR_CODE_RE.exec(message);
    if (nameMatch?.[1] && !errorByName.has(nameMatch[1])) {
      return null;
    }
  }

  const directCode = extractCustomCodeFromInstructionError(err);
  if (directCode !== null) {
    const matched = createMarketErrorByCode(directCode, fullContext);
    if (matched) return matched;
  }

  if (logs) {
    for (const line of logs) {
      const meta = matchTextForMeta(line);
      if (meta) {
        return new MarketProgramError(meta, fullContext);
      }
    }
  }

  if (message) {
    const meta = matchTextForMeta(message);
    if (meta) {
      return new MarketProgramError(meta, fullContext);
    }
  }

  return null;
}
