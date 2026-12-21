import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types.js";
import { DEFAULT_STORE_TIMEOUT_MS } from "./config.js";

export type FaucetLogStatus = "pending" | "confirmed" | "rejected" | "failed";

/**
 * PostgREST filter matching all rows that count toward rate-limit quota:
 * - pending / confirmed claims
 * - failed transfer attempts (rpc_transfer_error or null reject_reason),
 *   so an ambiguous transfer that may have landed onchain cannot be replayed
 *   for a double pay. Failures where nothing moved (QUOTA_FREEING_FAIL_REASONS)
 *   free quota. Keep this filter in sync with doesRowCountTowardQuota.
 */
export const QUOTA_COUNTING_OR_FILTER =
  "status.in.(pending,confirmed),and(status.eq.failed,reject_reason.eq.rpc_transfer_error),and(status.eq.failed,reject_reason.is.null)";

export const QUOTA_FREEING_FAIL_REASONS: ReadonlySet<string> = new Set([
  "insufficient_treasury_balance",
  "rpc_balance_error",
  "rpc_prepare_error",
  "rpc_tx_failed",
]);

export function doesRowCountTowardQuota(
  status: FaucetLogStatus,
  rejectReason: string | null,
): boolean {
  if (status === "pending" || status === "confirmed") {
    return true;
  }
  if (status === "failed") {
    return rejectReason === null || !QUOTA_FREEING_FAIL_REASONS.has(rejectReason);
  }
  return false;
}

export function createTimeoutFetch(
  timeoutMs: number,
  baseFetch: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    return baseFetch(input, { ...init, signal });
  };
}

export interface RecentClaimsQuery {
  ipHash: string;
  burnerPubkey: string;
  sinceIso: string;
  ipLimit: number;
  pubkeyLimit: number;
  globalLimit: number;
}

export interface RecentClaimsResult {
  ipClaimTimestampsMs: number[];
  pubkeyClaimTimestampsMs: number[];
  globalClaimTimestampsMs: number[];
}

export interface InsertPendingInput {
  burnerPubkey: string;
  amountLamports: number;
  ipHash: string;
  createdAtIso: string;
}

export interface AttachPendingSignatureInput {
  id: number;
  txSignature: string;
}

export interface MarkConfirmedInput {
  id: number;
  txSignature: string;
  treasuryBalanceLamports: number;
}

export interface MarkFailedInput {
  id: number;
  rejectReason: string;
  treasuryBalanceLamports: number | null;
}

export interface InsertRejectedInput {
  burnerPubkey: string;
  amountLamports: number;
  ipHash: string;
  rejectReason: string;
  createdAtIso: string;
}

export interface FaucetStore {
  getRecentActiveClaims(query: RecentClaimsQuery): Promise<RecentClaimsResult>;
  insertPending(input: InsertPendingInput): Promise<number>;
  attachPendingSignature(input: AttachPendingSignatureInput): Promise<void>;
  markConfirmed(input: MarkConfirmedInput): Promise<void>;
  markFailed(input: MarkFailedInput): Promise<void>;
  insertRejected(input: InsertRejectedInput): Promise<void>;
}

export interface SupabaseFaucetStoreOptions {
  timeoutMs?: number;
  client?: SupabaseClient<Database>;
}

export class SupabaseFaucetStore implements FaucetStore {
  private readonly client: SupabaseClient<Database>;
  private readonly timeoutMs: number;

  constructor(
    supabaseUrl: string,
    serviceRoleKey: string,
    options: SupabaseFaucetStoreOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    if (options.client) {
      this.client = options.client;
      return;
    }

    this.client = createClient<Database>(supabaseUrl, serviceRoleKey, {
      db: {
        retry: false,
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: createTimeoutFetch(this.timeoutMs),
      },
    });
  }

  async getRecentActiveClaims(query: RecentClaimsQuery): Promise<RecentClaimsResult> {
    const [ipResult, pubkeyResult, globalResult] = await Promise.all([
      this.client
        .from("faucet_log")
        .select("created_at")
        .eq("ip_hash", query.ipHash)
        .or(QUOTA_COUNTING_OR_FILTER)
        .gte("created_at", query.sinceIso)
        .order("created_at", { ascending: false })
        .limit(query.ipLimit)
        .abortSignal(AbortSignal.timeout(this.timeoutMs)),
      this.client
        .from("faucet_log")
        .select("created_at")
        .eq("burner_pubkey", query.burnerPubkey)
        .or(QUOTA_COUNTING_OR_FILTER)
        .gte("created_at", query.sinceIso)
        .order("created_at", { ascending: false })
        .limit(query.pubkeyLimit)
        .abortSignal(AbortSignal.timeout(this.timeoutMs)),
      this.client
        .from("faucet_log")
        .select("created_at")
        .or(QUOTA_COUNTING_OR_FILTER)
        .gte("created_at", query.sinceIso)
        .order("created_at", { ascending: false })
        .limit(query.globalLimit)
        .abortSignal(AbortSignal.timeout(this.timeoutMs)),
    ]);

    if (ipResult.error) {
      throw new Error(`Supabase ip_hash rate-limit query failed: ${ipResult.error.message}`);
    }
    if (pubkeyResult.error) {
      throw new Error(`Supabase burner_pubkey rate-limit query failed: ${pubkeyResult.error.message}`);
    }
    if (globalResult.error) {
      throw new Error(`Supabase global rate-limit query failed: ${globalResult.error.message}`);
    }

    return {
      ipClaimTimestampsMs: (ipResult.data ?? [])
        .map((row) => Date.parse(row.created_at))
        .sort((a, b) => a - b),
      pubkeyClaimTimestampsMs: (pubkeyResult.data ?? [])
        .map((row) => Date.parse(row.created_at))
        .sort((a, b) => a - b),
      globalClaimTimestampsMs: (globalResult.data ?? [])
        .map((row) => Date.parse(row.created_at))
        .sort((a, b) => a - b),
    };
  }

  async insertPending(input: InsertPendingInput): Promise<number> {
    const { data, error } = await this.client
      .from("faucet_log")
      .insert({
        burner_pubkey: input.burnerPubkey,
        amount_lamports: input.amountLamports,
        ip_hash: input.ipHash,
        status: "pending",
        created_at: input.createdAtIso,
      })
      .select("id")
      .abortSignal(AbortSignal.timeout(this.timeoutMs))
      .single();

    if (error || !data) {
      throw new Error(`Supabase insertPending failed: ${error?.message ?? "no row returned"}`);
    }
    return data.id;
  }

  async attachPendingSignature(input: AttachPendingSignatureInput): Promise<void> {
    const { error } = await this.client
      .from("faucet_log")
      .update({
        tx_signature: input.txSignature,
      })
      .eq("id", input.id)
      .abortSignal(AbortSignal.timeout(this.timeoutMs));

    if (error) {
      throw new Error(`Supabase attachPendingSignature failed: ${error.message}`);
    }
  }

  async markConfirmed(input: MarkConfirmedInput): Promise<void> {
    const { error } = await this.client
      .from("faucet_log")
      .update({
        status: "confirmed",
        tx_signature: input.txSignature,
        treasury_balance_lamports: input.treasuryBalanceLamports,
      })
      .eq("id", input.id)
      .abortSignal(AbortSignal.timeout(this.timeoutMs));

    if (error) {
      throw new Error(`Supabase markConfirmed failed: ${error.message}`);
    }
  }

  async markFailed(input: MarkFailedInput): Promise<void> {
    const { error } = await this.client
      .from("faucet_log")
      .update({
        status: "failed",
        reject_reason: input.rejectReason,
        treasury_balance_lamports: input.treasuryBalanceLamports,
      })
      .eq("id", input.id)
      .abortSignal(AbortSignal.timeout(this.timeoutMs));

    if (error) {
      throw new Error(`Supabase markFailed failed: ${error.message}`);
    }
  }

  async insertRejected(input: InsertRejectedInput): Promise<void> {
    const { error } = await this.client
      .from("faucet_log")
      .insert({
        burner_pubkey: input.burnerPubkey,
        amount_lamports: input.amountLamports,
        ip_hash: input.ipHash,
        status: "rejected",
        reject_reason: input.rejectReason,
        created_at: input.createdAtIso,
      })
      .abortSignal(AbortSignal.timeout(this.timeoutMs));

    if (error) {
      throw new Error(`Supabase insertRejected failed: ${error.message}`);
    }
  }
}
