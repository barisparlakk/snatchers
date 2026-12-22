import {
  DEFAULT_ER_RPC_URL,
  DEFAULT_ER_WS_URL,
  DEFAULT_L1_RPC_URL,
  SNATCHERS_PROGRAM_ID,
  deriveWsUrl,
} from "sdk";

export type SdkPublicKey = typeof SNATCHERS_PROGRAM_ID;

type SdkPublicKeyCtor = new (value: string | Uint8Array) => SdkPublicKey;

const PublicKeyCtor = SNATCHERS_PROGRAM_ID.constructor as unknown as SdkPublicKeyCtor;

/** Constructs an SDK-compatible v1 PublicKey without cross-version web3.js mismatch. */
export function toSdkPublicKey(value: string | Uint8Array | SdkPublicKey): SdkPublicKey {
  if (typeof value === "string" || value instanceof Uint8Array) {
    return new PublicKeyCtor(value);
  }
  return value;
}

export const DEFAULT_WATCHER_PORT = 4002;
export const DEFAULT_WATCHER_HOST = "0.0.0.0";
export const DEFAULT_DISCOVERY_POLL_MS = 10_000;
export const DEFAULT_SETTLE_POLL_MS = 3_000;
export const DEFAULT_ER_POLL_MS = 1_000;
export const DEFAULT_RESYNC_INTERVAL_MS = 30_000;
export const DEFAULT_MAX_ROOMS_PER_CYCLE = 25;
export const DEFAULT_STORE_TIMEOUT_MS = 5_000;
export const DEFAULT_STORE_MAX_RETRIES = 4;
export const DEFAULT_STORE_RETRY_BASE_MS = 250;
export const DEFAULT_RPC_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_LAG_MS = 60_000;
/** The pages in the room get this long after the end slot before the finisher steps in. */
export const DEFAULT_FINISH_GRACE_MS = 90_000;

export interface WatcherConfig {
  readonly port: number;
  readonly host: string;
  readonly l1RpcUrl: string;
  readonly l1WsUrl: string;
  readonly erRpcUrl: string;
  readonly erWsUrl: string;
  readonly programId: SdkPublicKey;
  readonly supabaseUrl: string;
  readonly supabaseServiceRoleKey: string;
  readonly discoveryPollMs: number;
  readonly settlePollMs: number;
  readonly erPollMs: number;
  readonly resyncIntervalMs: number;
  readonly maxRoomsPerCycle: number;
  readonly storeTimeoutMs: number;
  readonly storeMaxRetries: number;
  readonly storeRetryBaseMs: number;
  readonly rpcTimeoutMs: number;
  readonly maxLagMs: number;
  /** Not checked here: a wrong key only turns the finisher off, never the watcher. */
  readonly finisherSecretKey: string | null;
  readonly finishGraceMs: number;
}

function parsePositiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${name}: expected a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected a positive safe integer`);
  }
  return value;
}

function parseNonNegativeInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${name}: expected a non-negative integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${name}: expected a non-negative safe integer`);
  }
  return value;
}

function firstEnv(env: NodeJS.ProcessEnv, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) {
      return value;
    }
  }
  return undefined;
}

function requireEnv(env: NodeJS.ProcessEnv, names: readonly string[]): string {
  const value = firstEnv(env, names);
  if (value) {
    return value;
  }
  throw new Error(`Missing required environment variable: ${names.join(" or ")}`);
}

function validateUrl(raw: string, name: string, protocols: readonly string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${name}: expected a valid ${protocols.join(" or ")} URL`);
  }
  if (!protocols.includes(parsed.protocol)) {
    throw new Error(`Invalid ${name}: expected a ${protocols.join(" or ")} URL`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

function parseProgramId(raw: string | undefined): SdkPublicKey {
  if (!raw) {
    return SNATCHERS_PROGRAM_ID;
  }
  try {
    return toSdkPublicKey(raw);
  } catch {
    throw new Error("Invalid SNATCHERS_PROGRAM_ID: expected a base58 Solana public key");
  }
}

/**
 * Parses room watcher configuration from environment variables.
 * Never logs or puts `SUPABASE_SERVICE_ROLE_KEY` or `WATCHER_FINISHER_SECRET_KEY` into any thrown
 * error message.
 */
export function loadWatcherConfig(env: NodeJS.ProcessEnv = process.env): WatcherConfig {
  const l1RpcRaw =
    firstEnv(env, ["SOLANA_RPC_URL", "NEXT_PUBLIC_SOLANA_RPC_URL"]) ?? DEFAULT_L1_RPC_URL;
  const l1RpcUrl = validateUrl(l1RpcRaw, "SOLANA_RPC_URL", ["http:", "https:"]);

  const l1WsRaw = firstEnv(env, ["SOLANA_WS_URL", "NEXT_PUBLIC_SOLANA_WS_URL"]);
  const l1WsUrl = l1WsRaw
    ? validateUrl(l1WsRaw, "SOLANA_WS_URL", ["ws:", "wss:"])
    : deriveWsUrl(l1RpcUrl);

  const erRpcOverride = firstEnv(env, ["ER_RPC_URL", "NEXT_PUBLIC_ER_RPC_URL"]);
  const erRpcUrl = validateUrl(erRpcOverride ?? DEFAULT_ER_RPC_URL, "ER_RPC_URL", [
    "http:",
    "https:",
  ]);

  const erWsRaw = firstEnv(env, ["ER_WS_URL", "NEXT_PUBLIC_ER_WS_URL"]);
  const erWsUrl = erWsRaw
    ? validateUrl(erWsRaw, "ER_WS_URL", ["ws:", "wss:"])
    : erRpcOverride
      ? deriveWsUrl(erRpcUrl)
      : DEFAULT_ER_WS_URL;

  const supabaseUrlRaw = requireEnv(env, ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"]);
  const supabaseUrl = validateUrl(supabaseUrlRaw, "SUPABASE_URL", ["http:", "https:"]);

  const supabaseServiceRoleKey = requireEnv(env, ["SUPABASE_SERVICE_ROLE_KEY"]);

  const programId = parseProgramId(
    firstEnv(env, ["SNATCHERS_PROGRAM_ID", "NEXT_PUBLIC_SNATCHERS_PROGRAM_ID"]),
  );

  const port = parsePositiveInt(env, "WATCHER_PORT", DEFAULT_WATCHER_PORT);
  if (port > 65_535) {
    throw new Error("Invalid WATCHER_PORT: expected a port between 1 and 65535");
  }

  return {
    port,
    host: env.WATCHER_HOST?.trim() || DEFAULT_WATCHER_HOST,
    l1RpcUrl,
    l1WsUrl,
    erRpcUrl,
    erWsUrl,
    programId,
    supabaseUrl,
    supabaseServiceRoleKey,
    discoveryPollMs: parsePositiveInt(env, "WATCHER_DISCOVERY_POLL_MS", DEFAULT_DISCOVERY_POLL_MS),
    settlePollMs: parsePositiveInt(env, "WATCHER_SETTLE_POLL_MS", DEFAULT_SETTLE_POLL_MS),
    erPollMs: parsePositiveInt(env, "WATCHER_ER_POLL_MS", DEFAULT_ER_POLL_MS),
    resyncIntervalMs: parsePositiveInt(
      env,
      "WATCHER_RESYNC_INTERVAL_MS",
      DEFAULT_RESYNC_INTERVAL_MS,
    ),
    maxRoomsPerCycle: parsePositiveInt(
      env,
      "WATCHER_MAX_ROOMS_PER_CYCLE",
      DEFAULT_MAX_ROOMS_PER_CYCLE,
    ),
    storeTimeoutMs: parsePositiveInt(env, "WATCHER_STORE_TIMEOUT_MS", DEFAULT_STORE_TIMEOUT_MS),
    storeMaxRetries: parseNonNegativeInt(
      env,
      "WATCHER_STORE_MAX_RETRIES",
      DEFAULT_STORE_MAX_RETRIES,
    ),
    storeRetryBaseMs: parsePositiveInt(
      env,
      "WATCHER_STORE_RETRY_BASE_MS",
      DEFAULT_STORE_RETRY_BASE_MS,
    ),
    rpcTimeoutMs: parsePositiveInt(env, "WATCHER_RPC_TIMEOUT_MS", DEFAULT_RPC_TIMEOUT_MS),
    maxLagMs: parsePositiveInt(env, "WATCHER_MAX_LAG_MS", DEFAULT_MAX_LAG_MS),
    finisherSecretKey: firstEnv(env, ["WATCHER_FINISHER_SECRET_KEY"]) ?? null,
    finishGraceMs: parsePositiveInt(env, "WATCHER_FINISH_GRACE_MS", DEFAULT_FINISH_GRACE_MS),
  };
}

/** Returns a safe loggable summary of config with all secrets omitted. */
export function describeWatcherConfig(config: WatcherConfig): Record<string, unknown> {
  return {
    host: config.host,
    port: config.port,
    l1RpcUrl: config.l1RpcUrl,
    l1WsUrl: config.l1WsUrl,
    erRpcUrl: config.erRpcUrl,
    erWsUrl: config.erWsUrl,
    programId: config.programId.toBase58(),
    supabaseUrl: config.supabaseUrl,
    discoveryPollMs: config.discoveryPollMs,
    settlePollMs: config.settlePollMs,
    erPollMs: config.erPollMs,
    resyncIntervalMs: config.resyncIntervalMs,
    maxRoomsPerCycle: config.maxRoomsPerCycle,
    storeTimeoutMs: config.storeTimeoutMs,
    storeMaxRetries: config.storeMaxRetries,
    rpcTimeoutMs: config.rpcTimeoutMs,
    maxLagMs: config.maxLagMs,
    finishGraceMs: config.finishGraceMs,
  };
}
