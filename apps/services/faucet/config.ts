import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";

export const DEFAULT_FAUCET_AMOUNT_LAMPORTS = 50_000_000; // 0.05 SOL
export const DEFAULT_FEE_BUFFER_LAMPORTS = 10_000; // 0.00001 SOL tx fee reserve
export const SOLANA_SYSTEM_ACCOUNT_RENT_EXEMPT_MINIMUM_LAMPORTS = 890_880; // 0-byte system account rent-exempt floor
export const DEFAULT_RATE_LIMIT_WINDOW_SEC = 3_600; // 1 hour rolling window
export const DEFAULT_IP_LIMIT = 5; // max 5 drips per IP hash per window
export const DEFAULT_PUBKEY_LIMIT = 1; // max 1 drip per burner pubkey per window
export const DEFAULT_GLOBAL_LIMIT = 200; // max 200 drips across all callers per window
export const DEFAULT_LOW_BALANCE_LAMPORTS = 2_000_000_000; // 2 SOL
export const DEFAULT_ALERT_COOLDOWN_SEC = 300; // 5 minutes
export const DEFAULT_HEALTH_CACHE_TTL_MS = 15_000; // 15 seconds
export const DEFAULT_HEALTH_ERROR_CACHE_TTL_MS = 5_000; // 5 seconds
export const DEFAULT_STORE_TIMEOUT_MS = 5_000; // 5 seconds
export const DEFAULT_RPC_TIMEOUT_MS = 15_000; // 15 seconds
export const DEFAULT_LOCK_MAX_QUEUE_PER_KEY = 16;
export const DEFAULT_LOCK_MAX_TOTAL_QUEUE = 256;
export const DEFAULT_FAUCET_PORT = 4001;
export const DEFAULT_FAUCET_HOST = "0.0.0.0";
export const DEFAULT_CORS_ORIGINS = ["http://localhost:3000"] as const;
export const DEFAULT_CLIENT_IP_SOURCE: ClientIpSource = { kind: "socket" };

export type ClientIpSource =
  | { kind: "socket" }
  | { kind: "cf-connecting-ip" }
  | { kind: "fly-client-ip" }
  | { kind: "xff"; hopsFromRight: number };

export interface FaucetPolicyConfig {
  amountLamports: number;
  feeBufferLamports: number;
  rentExemptMinLamports: number;
  rateLimitWindowSec: number;
  ipLimit: number;
  pubkeyLimit: number;
  globalLimit: number;
  ipHashSalt: string;
  lowBalanceThresholdLamports: number;
  alertWebhookUrl: string | null;
  alertCooldownSec: number;
  healthCacheTtlMs: number;
  healthErrorCacheTtlMs?: number;
  rpcTimeoutMs: number;
  lockMaxQueuePerKey: number;
  lockMaxTotalQueue: number;
  ipTokenBucketCapacity?: number;
}

export interface FaucetServerConfig extends FaucetPolicyConfig {
  port: number;
  host: string;
  corsOrigins: string[];
  clientIpSource: ClientIpSource;
  solanaRpcUrl: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  treasuryKeypairRaw: string;
  storeTimeoutMs: number;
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

export function parseClientIpSource(raw: string | undefined): ClientIpSource {
  const value = raw?.trim().toLowerCase();
  if (!value || value === "socket") {
    return { kind: "socket" };
  }
  if (value === "cf-connecting-ip") {
    return { kind: "cf-connecting-ip" };
  }
  if (value === "fly-client-ip") {
    return { kind: "fly-client-ip" };
  }
  if (value.startsWith("xff:")) {
    const hopsRaw = value.slice(4);
    if (!/^\d+$/.test(hopsRaw)) {
      throw new Error(
        `Invalid FAUCET_CLIENT_IP_SOURCE "${raw}": expected xff:<positive integer>`,
      );
    }
    const hopsFromRight = Number(hopsRaw);
    if (!Number.isSafeInteger(hopsFromRight) || hopsFromRight <= 0) {
      throw new Error(
        `Invalid FAUCET_CLIENT_IP_SOURCE "${raw}": expected xff:<positive integer>`,
      );
    }
    return { kind: "xff", hopsFromRight };
  }

  throw new Error(
    `Invalid FAUCET_CLIENT_IP_SOURCE "${raw}": expected "socket", "cf-connecting-ip", "fly-client-ip", or "xff:<n>"`,
  );
}

function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) {
    return [...DEFAULT_CORS_ORIGINS];
  }
  const origins = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return origins.length > 0 ? origins : [...DEFAULT_CORS_ORIGINS];
}

function requireEnv(env: NodeJS.ProcessEnv, names: readonly string[]): string {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) {
      return value;
    }
  }
  throw new Error(`Missing required environment variable: ${names.join(" or ")}`);
}

/**
 * Loads the treasury Solana Keypair from either an inline JSON byte array
 * (e.g. "[12,34,...]") or a filesystem path to a Solana CLI JSON keypair file.
 * Never includes secret key bytes in thrown errors.
 */
export async function loadTreasuryKeypair(rawValue: string): Promise<Keypair> {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    throw new Error("TREASURY_KEYPAIR is empty");
  }

  let jsonText: string;
  if (trimmed.startsWith("[")) {
    jsonText = trimmed;
  } else {
    try {
      jsonText = readFileSync(trimmed, "utf8").trim();
    } catch {
      throw new Error("Failed to read TREASURY_KEYPAIR file");
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("TREASURY_KEYPAIR does not contain valid JSON");
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every(
      (byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255,
    )
  ) {
    throw new Error("TREASURY_KEYPAIR must be a JSON array of 64 bytes (0-255)");
  }

  try {
    return await Keypair.fromSecretKey(Uint8Array.from(parsed));
  } catch {
    throw new Error("TREASURY_KEYPAIR secret key is invalid");
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FaucetServerConfig {
  const solanaRpcUrl = requireEnv(env, ["SOLANA_RPC_URL", "NEXT_PUBLIC_SOLANA_RPC_URL"]);
  const supabaseUrl = requireEnv(env, ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"]);
  const supabaseServiceRoleKey = requireEnv(env, ["SUPABASE_SERVICE_ROLE_KEY"]);
  const treasuryKeypairRaw = requireEnv(env, ["TREASURY_KEYPAIR"]);
  const ipHashSalt = requireEnv(env, ["FAUCET_IP_HASH_SALT"]);

  const webhookRaw = env.FAUCET_ALERT_WEBHOOK_URL?.trim();
  let alertWebhookUrl: string | null = null;
  if (webhookRaw) {
    try {
      const parsed = new URL(webhookRaw);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Unsupported protocol");
      }
      alertWebhookUrl = parsed.toString();
    } catch {
      throw new Error("Invalid FAUCET_ALERT_WEBHOOK_URL: expected an http(s) URL");
    }
  }

  return {
    port: parsePositiveInt(env, "FAUCET_PORT", DEFAULT_FAUCET_PORT),
    host: env.FAUCET_HOST?.trim() || DEFAULT_FAUCET_HOST,
    corsOrigins: parseCorsOrigins(env.FAUCET_CORS_ORIGINS),
    clientIpSource: parseClientIpSource(env.FAUCET_CLIENT_IP_SOURCE),
    solanaRpcUrl,
    supabaseUrl,
    supabaseServiceRoleKey,
    treasuryKeypairRaw,
    ipHashSalt,
    amountLamports: parsePositiveInt(env, "FAUCET_AMOUNT_LAMPORTS", DEFAULT_FAUCET_AMOUNT_LAMPORTS),
    feeBufferLamports: parseNonNegativeInt(
      env,
      "FAUCET_FEE_BUFFER_LAMPORTS",
      DEFAULT_FEE_BUFFER_LAMPORTS,
    ),
    rentExemptMinLamports: SOLANA_SYSTEM_ACCOUNT_RENT_EXEMPT_MINIMUM_LAMPORTS,
    rateLimitWindowSec: parsePositiveInt(
      env,
      "FAUCET_RATE_LIMIT_WINDOW_SEC",
      DEFAULT_RATE_LIMIT_WINDOW_SEC,
    ),
    ipLimit: parsePositiveInt(env, "FAUCET_IP_LIMIT", DEFAULT_IP_LIMIT),
    pubkeyLimit: parsePositiveInt(env, "FAUCET_PUBKEY_LIMIT", DEFAULT_PUBKEY_LIMIT),
    globalLimit: parsePositiveInt(env, "FAUCET_GLOBAL_LIMIT", DEFAULT_GLOBAL_LIMIT),
    lowBalanceThresholdLamports: parseNonNegativeInt(
      env,
      "FAUCET_LOW_BALANCE_LAMPORTS",
      DEFAULT_LOW_BALANCE_LAMPORTS,
    ),
    alertWebhookUrl,
    alertCooldownSec: parseNonNegativeInt(
      env,
      "FAUCET_ALERT_COOLDOWN_SEC",
      DEFAULT_ALERT_COOLDOWN_SEC,
    ),
    healthCacheTtlMs: parseNonNegativeInt(
      env,
      "FAUCET_HEALTH_CACHE_TTL_MS",
      DEFAULT_HEALTH_CACHE_TTL_MS,
    ),
    healthErrorCacheTtlMs: parseNonNegativeInt(
      env,
      "FAUCET_HEALTH_ERROR_CACHE_TTL_MS",
      DEFAULT_HEALTH_ERROR_CACHE_TTL_MS,
    ),
    storeTimeoutMs: parsePositiveInt(env, "FAUCET_STORE_TIMEOUT_MS", DEFAULT_STORE_TIMEOUT_MS),
    rpcTimeoutMs: parsePositiveInt(env, "FAUCET_RPC_TIMEOUT_MS", DEFAULT_RPC_TIMEOUT_MS),
    lockMaxQueuePerKey: parsePositiveInt(
      env,
      "FAUCET_LOCK_MAX_QUEUE_PER_KEY",
      DEFAULT_LOCK_MAX_QUEUE_PER_KEY,
    ),
    lockMaxTotalQueue: parsePositiveInt(
      env,
      "FAUCET_LOCK_MAX_TOTAL_QUEUE",
      DEFAULT_LOCK_MAX_TOTAL_QUEUE,
    ),
  };
}
