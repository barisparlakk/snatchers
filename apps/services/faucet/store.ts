import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types.js";

export type FaucetLogStatus = "pending" | "confirmed" | "rejected" | "failed";

export interface RecentClaimsQuery {
  ipHash: string;
  burnerPubkey: string;
  sinceIso: string;
}

export interface RecentClaimsResult {
  ipClaimTimestampsMs: number[];
  pubkeyClaimTimestampsMs: number[];
}

export interface InsertPendingInput {
  burnerPubkey: string;
  amountLamports: number;
  ipHash: string;
  createdAtIso: string;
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
  markConfirmed(input: MarkConfirmedInput): Promise<void>;
  markFailed(input: MarkFailedInput): Promise<void>;
  insertRejected(input: InsertRejectedInput): Promise<void>;
}

const ACTIVE_RATE_LIMIT_STATUSES: readonly FaucetLogStatus[] = ["pending", "confirmed"];

export class SupabaseFaucetStore implements FaucetStore {
  private readonly client: SupabaseClient<Database>;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient<Database>(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }

  async getRecentActiveClaims(query: RecentClaimsQuery): Promise<RecentClaimsResult> {
    const [ipResult, pubkeyResult] = await Promise.all([
      this.client
        .from("faucet_log")
        .select("created_at")
        .eq("ip_hash", query.ipHash)
        .in("status", [...ACTIVE_RATE_LIMIT_STATUSES])
        .gte("created_at", query.sinceIso)
        .order("created_at", { ascending: true }),
      this.client
        .from("faucet_log")
        .select("created_at")
        .eq("burner_pubkey", query.burnerPubkey)
        .in("status", [...ACTIVE_RATE_LIMIT_STATUSES])
        .gte("created_at", query.sinceIso)
        .order("created_at", { ascending: true }),
    ]);

    if (ipResult.error) {
      throw new Error(`Supabase ip_hash rate-limit query failed: ${ipResult.error.message}`);
    }
    if (pubkeyResult.error) {
      throw new Error(`Supabase burner_pubkey rate-limit query failed: ${pubkeyResult.error.message}`);
    }

    return {
      ipClaimTimestampsMs: (ipResult.data ?? []).map((row) => Date.parse(row.created_at)),
      pubkeyClaimTimestampsMs: (pubkeyResult.data ?? []).map((row) => Date.parse(row.created_at)),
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
      .single();

    if (error || !data) {
      throw new Error(`Supabase insertPending failed: ${error?.message ?? "no row returned"}`);
    }
    return data.id;
  }

  async markConfirmed(input: MarkConfirmedInput): Promise<void> {
    const { error } = await this.client
      .from("faucet_log")
      .update({
        status: "confirmed",
        tx_signature: input.txSignature,
        treasury_balance_lamports: input.treasuryBalanceLamports,
      })
      .eq("id", input.id);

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
      .eq("id", input.id);

    if (error) {
      throw new Error(`Supabase markFailed failed: ${error.message}`);
    }
  }

  async insertRejected(input: InsertRejectedInput): Promise<void> {
    const { error } = await this.client.from("faucet_log").insert({
      burner_pubkey: input.burnerPubkey,
      amount_lamports: input.amountLamports,
      ip_hash: input.ipHash,
      status: "rejected",
      reject_reason: input.rejectReason,
      created_at: input.createdAtIso,
    });

    if (error) {
      throw new Error(`Supabase insertRejected failed: ${error.message}`);
    }
  }
}
