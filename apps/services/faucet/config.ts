import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";

export const DEFAULT_FAUCET_AMOUNT_LAMPORTS = 50_000_000; // 0.05 SOL
export const DEFAULT_FEE_BUFFER_LAMPORTS = 10_000; // 0.00001 SOL tx fee reserve
export const DEFAULT_RATE_LIMIT_WINDOW_SEC = 3_600; // 1 hour rolling window
export const DEFAULT_IP_LIMIT = 5; // max 5 drips per IP hash per window
export const DEFAULT_PUBKEY_LIMIT = 1; // max 1 drip per burner pubkey per window
export const DEFAULT_LOW_BALANCE_LAMPORTS = 2_000_000_000; // 2 SOL
export const DEFAULT_ALERT_COOLDOWN_SEC = 300; // 5 minutes
export const DEFAULT_FAUCET_PORT = 4001;
export const DEFAULT_FAUCET_HOST = "0.0.0.0";
export const DEFAULT_CORS_ORIGINS = ["http://localhost:3000"] as const;

export interface FaucetPolicyConfig {
  amountLamports: number;
  feeBufferLamports: number;
  rateLimitWindowSec: number;
  ipLimit: number;
  pubkeyLimit: number;
  ipHashSalt: string;
  lowBalanceThresholdLamports: number;
  alertWebhookUrl: string | null;
  alertCooldownSec: number;
}

export interface FaucetServerConfig extends FaucetPolicyConfig {
  port: number;
  host: string;
  corsOrigins: string[];
  trustProxy: boolean;
  solanaRpcUrl: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  treasuryKeypairRaw: string;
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

function parseBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) {
    return fallback;
  }
  if (raw === "true" || raw === "1") {
    return true;
  }
  if (raw === "false" || raw === "0") {
    return false;
  }
  throw new Error(`Invalid ${name}: expected "true" or "false"`);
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
    !parsed.every((byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255)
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
    trustProxy: parseBoolean(env, "FAUCET_TRUST_PROXY", false),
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
    rateLimitWindowSec: parsePositiveInt(
      env,
      "FAUCET_RATE_LIMIT_WINDOW_SEC",
      DEFAULT_RATE_LIMIT_WINDOW_SEC,
    ),
    ipLimit: parsePositiveInt(env, "FAUCET_IP_LIMIT", DEFAULT_IP_LIMIT),
    pubkeyLimit: parsePositiveInt(env, "FAUCET_PUBKEY_LIMIT", DEFAULT_PUBKEY_LIMIT),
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
  };
}
