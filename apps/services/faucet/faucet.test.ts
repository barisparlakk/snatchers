import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createRawHttpServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "../supabase/database.types.js";
import {
  LowBalanceAlertMonitor,
  type Logger,
  type LowBalanceAlertPayload,
} from "./alerts.js";
import {
  DEFAULT_FAUCET_AMOUNT_LAMPORTS,
  DEFAULT_FEE_BUFFER_LAMPORTS,
  DEFAULT_GLOBAL_LIMIT,
  DEFAULT_HEALTH_CACHE_TTL_MS,
  DEFAULT_IP_LIMIT,
  DEFAULT_LOCK_MAX_QUEUE_PER_KEY,
  DEFAULT_LOCK_MAX_TOTAL_QUEUE,
  DEFAULT_LOW_BALANCE_LAMPORTS,
  DEFAULT_PUBKEY_LIMIT,
  DEFAULT_RATE_LIMIT_WINDOW_SEC,
  DEFAULT_RPC_TIMEOUT_MS,
  SOLANA_SYSTEM_ACCOUNT_RENT_EXEMPT_MINIMUM_LAMPORTS,
  loadConfig,
  loadTreasuryKeypair,
  parseClientIpSource,
  type ClientIpSource,
  type FaucetPolicyConfig,
} from "./config.js";
import { encodeBase58, hashIp, normalizeIp, parseCanonicalPubkey } from "./crypto.js";
import {
  DEFAULT_SERVER_HEADERS_TIMEOUT_MS,
  DEFAULT_SERVER_MAX_CONNECTIONS,
  DEFAULT_SERVER_REQUEST_TIMEOUT_MS,
  createFaucetServer,
} from "./http.js";
import { FaucetService } from "./service.js";
import type {
  OnchainSignatureState,
  PreparedTransfer,
  SolanaTransferClient,
} from "./solana.js";
import {
  QUOTA_COUNTING_OR_FILTER,
  SupabaseFaucetStore,
  createTimeoutFetch,
  doesRowCountTowardQuota,
  type AttachPendingSignatureInput,
  type FaucetLogStatus,
  type FaucetStore,
  type InsertPendingInput,
  type InsertRejectedInput,
  type MarkConfirmedInput,
  type MarkFailedInput,
  type RecentClaimsQuery,
  type RecentClaimsResult,
} from "./store.js";

interface FakeFaucetLogRow {
  id: number;
  created_at: string;
  burner_pubkey: string;
  amount_lamports: number;
  ip_hash: string;
  status: FaucetLogStatus;
  tx_signature: string | null;
  reject_reason: string | null;
  treasury_balance_lamports: number | null;
}

class InMemoryFaucetStore implements FaucetStore {
  readonly rows: FakeFaucetLogRow[] = [];
  private nextId = 1;
  failNextQuery = false;
  failNextAttachSignature = false;
  failNextConfirm = false;
  queryCallCount = 0;
  queryHook: (() => Promise<void>) | null = null;

  async getRecentActiveClaims(query: RecentClaimsQuery): Promise<RecentClaimsResult> {
    this.queryCallCount += 1;
    // Async yield so concurrent requests actually contend on KeyedLock.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.queryHook) {
      await this.queryHook();
    }
    if (this.failNextQuery) {
      this.failNextQuery = false;
      throw new Error("Simulated Supabase outage");
    }

    const sinceMs = Date.parse(query.sinceIso);
    const ipClaimTimestampsMs: number[] = [];
    const pubkeyClaimTimestampsMs: number[] = [];
    const globalClaimTimestampsMs: number[] = [];

    for (const row of this.rows) {
      if (!doesRowCountTowardQuota(row.status, row.reject_reason)) {
        continue;
      }
      const createdMs = Date.parse(row.created_at);
      if (createdMs < sinceMs) {
        continue;
      }
      globalClaimTimestampsMs.push(createdMs);
      if (row.ip_hash === query.ipHash) {
        ipClaimTimestampsMs.push(createdMs);
      }
      if (row.burner_pubkey === query.burnerPubkey) {
        pubkeyClaimTimestampsMs.push(createdMs);
      }
    }

    const takeNewest = (arr: number[], limit: number): number[] =>
      arr
        .sort((a, b) => b - a)
        .slice(0, limit)
        .sort((a, b) => a - b);

    return {
      ipClaimTimestampsMs: takeNewest(ipClaimTimestampsMs, query.ipLimit),
      pubkeyClaimTimestampsMs: takeNewest(pubkeyClaimTimestampsMs, query.pubkeyLimit),
      globalClaimTimestampsMs: takeNewest(globalClaimTimestampsMs, query.globalLimit),
    };
  }

  async insertPending(input: InsertPendingInput): Promise<number> {
    // Async yield so concurrent bursts would race here if KeyedLock were disabled.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const id = this.nextId++;
    this.rows.push({
      id,
      created_at: input.createdAtIso,
      burner_pubkey: input.burnerPubkey,
      amount_lamports: input.amountLamports,
      ip_hash: input.ipHash,
      status: "pending",
      tx_signature: null,
      reject_reason: null,
      treasury_balance_lamports: null,
    });
    return id;
  }

  async attachPendingSignature(input: AttachPendingSignatureInput): Promise<void> {
    if (this.failNextAttachSignature) {
      this.failNextAttachSignature = false;
      throw new Error("Simulated attachPendingSignature outage");
    }
    const row = this.rows.find((entry) => entry.id === input.id);
    if (!row) {
      throw new Error(`Row ${input.id} not found`);
    }
    row.tx_signature = input.txSignature;
  }

  async markConfirmed(input: MarkConfirmedInput): Promise<void> {
    if (this.failNextConfirm) {
      this.failNextConfirm = false;
      throw new Error("Simulated Supabase confirm update error");
    }
    const row = this.rows.find((entry) => entry.id === input.id);
    if (!row) {
      throw new Error(`Row ${input.id} not found`);
    }
    row.status = "confirmed";
    row.tx_signature = input.txSignature;
    row.treasury_balance_lamports = input.treasuryBalanceLamports;
  }

  async markFailed(input: MarkFailedInput): Promise<void> {
    const row = this.rows.find((entry) => entry.id === input.id);
    if (!row) {
      throw new Error(`Row ${input.id} not found`);
    }
    row.status = "failed";
    row.reject_reason = input.rejectReason;
    row.treasury_balance_lamports = input.treasuryBalanceLamports;
  }

  async insertRejected(input: InsertRejectedInput): Promise<void> {
    const id = this.nextId++;
    this.rows.push({
      id,
      created_at: input.createdAtIso,
      burner_pubkey: input.burnerPubkey,
      amount_lamports: input.amountLamports,
      ip_hash: input.ipHash,
      status: "rejected",
      tx_signature: null,
      reject_reason: input.rejectReason,
      treasury_balance_lamports: null,
    });
  }
}

class FakeSolanaTransferClient implements SolanaTransferClient {
  readonly treasuryPubkey: string;
  balanceLamports: number;
  balanceCallCount = 0;
  balanceDelayMs = 0;
  failBalance = false;
  hangBalance = false;
  failPrepare = false;
  failTransfer = false;
  landThenThrow = false;
  statusAfterThrow: OnchainSignatureState = "unknown";
  transferDelayMs = 0;
  readonly transfers: Array<{ recipientPubkey: string; amountLamports: number; signature: string }> =
    [];
  private readonly preparedMeta = new Map<
    string,
    { recipientPubkey: string; amountLamports: number }
  >();
  private readonly onchainSignatures = new Map<string, OnchainSignatureState>();
  private txCounter = 0;

  constructor(treasuryPubkey: string, initialBalanceLamports = 10 * LAMPORTS_PER_SOL) {
    this.treasuryPubkey = treasuryPubkey;
    this.balanceLamports = initialBalanceLamports;
  }

  async getTreasuryBalanceLamports(): Promise<number> {
    this.balanceCallCount += 1;
    if (this.balanceDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.balanceDelayMs));
    }
    if (this.hangBalance) {
      return new Promise<number>(() => {
        // intentionally never resolves to test RPC timeout
      });
    }
    if (this.failBalance) {
      throw new Error("Simulated RPC balance failure");
    }
    return this.balanceLamports;
  }

  async prepareTransfer(recipientPubkey: string, amountLamports: number): Promise<PreparedTransfer> {
    if (this.failPrepare) {
      throw new Error("Simulated getLatestBlockhash failure");
    }
    this.txCounter += 1;
    const signature = `fake_tx_sig_${this.txCounter}_${recipientPubkey.slice(0, 8)}`;
    this.preparedMeta.set(signature, { recipientPubkey, amountLamports });
    return {
      signature,
      rawTransaction: new Uint8Array([this.txCounter & 0xff]),
      blockhash: "11111111111111111111111111111111",
      lastValidBlockHeight: 1_000,
    };
  }

  async sendSignedTransfer(prepared: PreparedTransfer): Promise<string> {
    if (this.transferDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.transferDelayMs));
    }
    const meta = this.preparedMeta.get(prepared.signature);
    if (!meta) {
      throw new Error("Unknown prepared transfer");
    }

    if (this.landThenThrow) {
      // Simulates a transaction that lands onchain before confirmation times out.
      this.balanceLamports = Math.max(0, this.balanceLamports - meta.amountLamports - 5_000);
      this.transfers.push({
        recipientPubkey: meta.recipientPubkey,
        amountLamports: meta.amountLamports,
        signature: prepared.signature,
      });
      this.onchainSignatures.set(prepared.signature, this.statusAfterThrow);
      throw new Error("Simulated confirmation timeout after tx landed");
    }

    if (this.failTransfer) {
      this.onchainSignatures.set(prepared.signature, "failed");
      throw new Error("Simulated RPC sendAndConfirm failure");
    }

    this.balanceLamports = Math.max(0, this.balanceLamports - meta.amountLamports - 5_000);
    this.transfers.push({
      recipientPubkey: meta.recipientPubkey,
      amountLamports: meta.amountLamports,
      signature: prepared.signature,
    });
    this.onchainSignatures.set(prepared.signature, "confirmed");
    return prepared.signature;
  }

  async getSignatureStatus(signature: string): Promise<OnchainSignatureState> {
    return this.onchainSignatures.get(signature) ?? "unknown";
  }
}

class RecordingLogger implements Logger {
  readonly entries: Array<{ level: "info" | "warn" | "error"; entry: Record<string, unknown> }> = [];

  info(entry: Record<string, unknown>): void {
    this.entries.push({ level: "info", entry });
  }

  warn(entry: Record<string, unknown>): void {
    this.entries.push({ level: "warn", entry });
  }

  error(entry: Record<string, unknown>): void {
    this.entries.push({ level: "error", entry });
  }
}

function makePolicy(overrides: Partial<FaucetPolicyConfig> = {}): FaucetPolicyConfig {
  return {
    amountLamports: DEFAULT_FAUCET_AMOUNT_LAMPORTS,
    feeBufferLamports: DEFAULT_FEE_BUFFER_LAMPORTS,
    rentExemptMinLamports: SOLANA_SYSTEM_ACCOUNT_RENT_EXEMPT_MINIMUM_LAMPORTS,
    rateLimitWindowSec: DEFAULT_RATE_LIMIT_WINDOW_SEC,
    ipLimit: DEFAULT_IP_LIMIT,
    pubkeyLimit: DEFAULT_PUBKEY_LIMIT,
    globalLimit: DEFAULT_GLOBAL_LIMIT,
    ipHashSalt: "test-server-salt-do-not-use-in-prod",
    lowBalanceThresholdLamports: DEFAULT_LOW_BALANCE_LAMPORTS,
    alertWebhookUrl: null,
    alertCooldownSec: 300,
    healthCacheTtlMs: DEFAULT_HEALTH_CACHE_TTL_MS,
    rpcTimeoutMs: DEFAULT_RPC_TIMEOUT_MS,
    lockMaxQueuePerKey: DEFAULT_LOCK_MAX_QUEUE_PER_KEY,
    lockMaxTotalQueue: DEFAULT_LOCK_MAX_TOTAL_QUEUE,
    ...overrides,
  };
}

const openServers: Array<{ close: (cb: () => void) => void }> = [];

async function randomPubkey(): Promise<string> {
  return (await Keypair.generate()).publicKey.toBase58();
}

async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function startTestServer(options: {
  policy?: Partial<FaucetPolicyConfig>;
  initialBalanceLamports?: number;
  corsOrigins?: string[];
  clientIpSource?: ClientIpSource;
  now?: () => number;
  webhookCalls?: Array<{ url: string; payload: LowBalanceAlertPayload }>;
  webhookSender?: (url: string, payload: LowBalanceAlertPayload) => Promise<void>;
}) {
  const store = new InMemoryFaucetStore();
  const solana = new FakeSolanaTransferClient(await randomPubkey(), options.initialBalanceLamports);
  const logger = new RecordingLogger();
  const policy = makePolicy(options.policy);
  const webhookCalls = options.webhookCalls ?? [];

  const alertMonitor = new LowBalanceAlertMonitor({
    thresholdLamports: policy.lowBalanceThresholdLamports,
    webhookUrl: policy.alertWebhookUrl,
    cooldownSec: policy.alertCooldownSec,
    logger,
    now: options.now,
    webhookSender:
      options.webhookSender ??
      (async (url, payload) => {
        webhookCalls.push({ url, payload });
      }),
  });

  const service = new FaucetService({
    config: policy,
    store,
    solana,
    alertMonitor,
    logger,
    now: options.now,
  });

  const server = createFaucetServer({
    service,
    corsOrigins: options.corsOrigins ?? ["https://snatchers.example"],
    clientIpSource: options.clientIpSource ?? { kind: "xff", hopsFromRight: 1 },
    logger,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  openServers.push(server);
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return { baseUrl, server, store, solana, logger, service, policy, webhookCalls };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

describe("Faucet API", () => {
  it("abuse test (S4): 20 rapid sequential requests rate-limit after ipLimit, cap DB queries, and write at most 1 rejected row", async () => {
    const ipLimit = 5;
    const { baseUrl, store, solana } = await startTestServer({
      policy: { ipLimit, pubkeyLimit: 1, rateLimitWindowSec: 3600 },
    });

    const statuses: number[] = [];
    const retryAfterHeaders: Array<string | null> = [];
    const retryAfterBodies: number[] = [];

    for (let i = 0; i < 20; i++) {
      const burner = await randomPubkey();
      const res = await fetch(`${baseUrl}/faucet`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.42",
        },
        body: JSON.stringify({ pubkey: burner }),
      });

      statuses.push(res.status);
      const json = (await res.json()) as Record<string, unknown>;

      if (i < ipLimit) {
        expect(res.status).toBe(200);
        expect(json.amountLamports).toBe(50_000_000);
        expect(typeof json.signature).toBe("string");
      } else {
        expect(res.status).toBe(429);
        expect(json.error).toBe("rate_limited");
        expect(typeof json.retryAfterSec).toBe("number");
        expect((json.retryAfterSec as number) >= 1).toBe(true);
        retryAfterHeaders.push(res.headers.get("retry-after"));
        retryAfterBodies.push(json.retryAfterSec as number);
      }
    }

    expect(statuses.filter((s) => s === 200)).toHaveLength(ipLimit);
    expect(statuses.filter((s) => s === 429)).toHaveLength(20 - ipLimit);
    expect(solana.transfers).toHaveLength(ipLimit);
    expect(retryAfterHeaders.every((value) => value !== null && Number(value) >= 1)).toBe(true);
    expect(retryAfterBodies.every((value) => value <= 3600)).toBe(true);

    // S4: rate-limit cache + single rejected audit row per key per window.
    expect(store.queryCallCount).toBe(ipLimit + 1);
    expect(store.rows.filter((r) => r.status === "confirmed")).toHaveLength(ipLimit);
    expect(store.rows.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(store.rows.every((r) => r.ip_hash !== "198.51.100.42")).toBe(true);
    expect(store.rows.every((r) => r.amount_lamports === 50_000_000)).toBe(true);
  });

  it("abuse test (S3 concurrent burst): 20 simultaneous requests serialize through KeyedLock and cannot bypass ipLimit", async () => {
    const ipLimit = 4;
    const { service, solana, store } = await startTestServer({
      policy: {
        ipLimit,
        pubkeyLimit: 1,
        // Keep token bucket and lock queue above 20 so all 20 requests genuinely contend on KeyedLock.
        ipTokenBucketCapacity: 30,
        lockMaxQueuePerKey: 30,
      },
    });
    solana.transferDelayMs = 15;

    const burners = await Promise.all(Array.from({ length: 20 }, () => randomPubkey()));
    // Call service.requestFaucet concurrently on the same tick so all 20 overlap across
    // the store's setImmediate yields if KeyedLock is disabled.
    const results = await Promise.all(
      burners.map((pubkey) => service.requestFaucet({ pubkey, clientIp: "203.0.113.77" })),
    );

    const statusCodes = results.map((r) => r.status);
    expect(statusCodes.filter((s) => s === 200)).toHaveLength(ipLimit);
    expect(statusCodes.filter((s) => s === 429)).toHaveLength(20 - ipLimit);
    expect(solana.transfers).toHaveLength(ipLimit);
    expect(store.rows.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("abuse test (S3 HTTP concurrent burst): 20 simultaneous HTTP requests overlap in store and serialize through KeyedLock", async () => {
    const ipLimit = 4;
    const { baseUrl, solana, store } = await startTestServer({
      policy: {
        ipLimit,
        pubkeyLimit: 1,
        ipTokenBucketCapacity: 30,
        lockMaxQueuePerKey: 30,
      },
    });
    // Small store query latency so HTTP connections genuinely overlap on the server.
    store.queryHook = () => new Promise((resolve) => setTimeout(resolve, 10));
    solana.transferDelayMs = 15;

    const burners = await Promise.all(Array.from({ length: 20 }, () => randomPubkey()));
    const responses = await Promise.all(
      burners.map((burner) =>
        fetch(`${baseUrl}/faucet`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.78",
          },
          body: JSON.stringify({ pubkey: burner }),
        }),
      ),
    );

    const statusCodes = responses.map((r) => r.status);
    expect(statusCodes.filter((s) => s === 200)).toHaveLength(ipLimit);
    expect(statusCodes.filter((s) => s === 429)).toHaveLength(20 - ipLimit);
    expect(solana.transfers).toHaveLength(ipLimit);
    expect(store.rows.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("B1: socket mode ignores X-Forwarded-For, CF-Connecting-IP, and Fly-Client-IP", async () => {
    const ipLimit = 3;
    const { baseUrl, solana } = await startTestServer({
      clientIpSource: { kind: "socket" },
      policy: { ipLimit, pubkeyLimit: 1 },
    });

    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${baseUrl}/faucet`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": `198.51.100.${i + 1}`,
          "fly-client-ip": `203.0.113.${i + 1}`,
          "x-forwarded-for": `192.0.2.${i + 1}`,
        },
        body: JSON.stringify({ pubkey: await randomPubkey() }),
      });
      statuses.push(res.status);
    }

    expect(statuses.filter((s) => s === 200)).toHaveLength(ipLimit);
    expect(statuses.filter((s) => s === 429)).toHaveLength(20 - ipLimit);
    expect(solana.transfers).toHaveLength(ipLimit);
  });

  it("B1: cf-connecting-ip, fly-client-ip, and xff:<n> trust only their configured source", async () => {
    // cf-connecting-ip mode ignores x-forwarded-for & fly-client-ip
    const cfServer = await startTestServer({
      clientIpSource: { kind: "cf-connecting-ip" },
      policy: { ipLimit: 1, pubkeyLimit: 5 },
    });
    const cf1 = await fetch(`${cfServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.10",
        "x-forwarded-for": "192.0.2.1",
        "fly-client-ip": "203.0.113.1",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(cf1.status).toBe(200);
    // Rotating x-forwarded-for & fly-client-ip cannot bypass cf-connecting-ip
    const cf2 = await fetch(`${cfServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "198.51.100.10",
        "x-forwarded-for": "192.0.2.99",
        "fly-client-ip": "203.0.113.99",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(cf2.status).toBe(429);

    // fly-client-ip mode ignores cf-connecting-ip & x-forwarded-for
    const flyServer = await startTestServer({
      clientIpSource: { kind: "fly-client-ip" },
      policy: { ipLimit: 1, pubkeyLimit: 5 },
    });
    const fly1 = await fetch(`${flyServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "fly-client-ip": "203.0.113.20",
        "cf-connecting-ip": "198.51.100.1",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(fly1.status).toBe(200);
    const fly2 = await fetch(`${flyServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "fly-client-ip": "203.0.113.20",
        "cf-connecting-ip": "198.51.100.2",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(fly2.status).toBe(429);

    // xff:2 takes 2nd entry from the RIGHT (ignoring spoofed leftmost entries and cf-connecting-ip)
    const xffServer = await startTestServer({
      clientIpSource: { kind: "xff", hopsFromRight: 2 },
      policy: { ipLimit: 1, pubkeyLimit: 5 },
    });
    const xff1 = await fetch(`${xffServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "1.1.1.1, 198.51.100.88, 10.0.0.1",
        "cf-connecting-ip": "9.9.9.1",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(xff1.status).toBe(200);
    // Changing leftmost spoofed IP & cf header still resolves to 198.51.100.88 -> 429
    const xff2 = await fetch(`${xffServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "2.2.2.2, 3.3.3.3, 198.51.100.88, 10.0.0.2",
        "cf-connecting-ip": "9.9.9.2",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(xff2.status).toBe(429);
    // Different real client 2 hops from right -> 200
    const xff3 = await fetch(`${xffServer.baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.89, 10.0.0.1",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(xff3.status).toBe(200);
  });

  it("S1: rejects non-JSON Content-Type with 415 and disallowed Origin on POST /faucet with 403", async () => {
    const { baseUrl, solana } = await startTestServer({
      corsOrigins: ["https://snatchers.example"],
    });
    const pubkey = await randomPubkey();

    const textPlain = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ pubkey }),
    });
    expect(textPlain.status).toBe(415);
    expect(await textPlain.json()).toEqual({ error: "unsupported_media_type" });

    const forbiddenOrigin = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ pubkey }),
    });
    expect(forbiddenOrigin.status).toBe(403);
    expect(await forbiddenOrigin.json()).toEqual({ error: "forbidden_origin" });

    const allowedOrigin = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        origin: "https://snatchers.example",
      },
      body: JSON.stringify({ pubkey }),
    });
    expect(allowedOrigin.status).toBe(200);
    expect(allowedOrigin.headers.get("access-control-allow-origin")).toBe(
      "https://snatchers.example",
    );
    expect(solana.transfers).toHaveLength(1);
  });

  it("F1: 40 concurrent requests from distinct IPs/pubkeys with slow store all return 200 (global exempt from per-key cap)", async () => {
    const { service, store, solana } = await startTestServer({
      policy: {
        lockMaxQueuePerKey: 16,
        lockMaxTotalQueue: 256,
        globalLimit: 200,
        ipLimit: 5,
        pubkeyLimit: 1,
      },
      initialBalanceLamports: 100 * LAMPORTS_PER_SOL,
    });
    store.queryHook = () => new Promise((resolve) => setTimeout(resolve, 10));

    const burners = await Promise.all(Array.from({ length: 40 }, () => randomPubkey()));
    const results = await Promise.all(
      burners.map((pubkey, idx) =>
        service.requestFaucet({ pubkey, clientIp: `198.51.100.${idx + 1}` }),
      ),
    );

    expect(results.filter((r) => r.status === 200)).toHaveLength(40);
    expect(solana.transfers).toHaveLength(40);
  });

  it("F3: prepareTransfer, attachPendingSignature, and definitively failed tx all free quota while unknown status keeps counting", async () => {
    const { baseUrl, solana, store } = await startTestServer({
      policy: { ipLimit: 5, pubkeyLimit: 1 },
    });

    // 1. prepareTransfer failure -> 503 (rpc_prepare_error) -> retry succeeds (200)
    const burner1 = await randomPubkey();
    solana.failPrepare = true;
    const prepFail = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.41" },
      body: JSON.stringify({ pubkey: burner1 }),
    });
    expect(prepFail.status).toBe(503);
    expect(store.rows[0]?.reject_reason).toBe("rpc_prepare_error");
    solana.failPrepare = false;
    const prepRetry = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.41" },
      body: JSON.stringify({ pubkey: burner1 }),
    });
    expect(prepRetry.status).toBe(200);

    // 2. attachPendingSignature failure -> 503 (rpc_prepare_error) -> retry succeeds (200)
    const burner2 = await randomPubkey();
    store.failNextAttachSignature = true;
    const attachFail = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.42" },
      body: JSON.stringify({ pubkey: burner2 }),
    });
    expect(attachFail.status).toBe(503);
    expect(store.rows[2]?.reject_reason).toBe("rpc_prepare_error");
    const attachRetry = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.42" },
      body: JSON.stringify({ pubkey: burner2 }),
    });
    expect(attachRetry.status).toBe(200);

    // 3. sendSignedTransfer throws AND getSignatureStatus is definitively "failed" -> 503 (rpc_tx_failed) -> retry succeeds (200)
    const burner3 = await randomPubkey();
    solana.failTransfer = true;
    const txFailed = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.43" },
      body: JSON.stringify({ pubkey: burner3 }),
    });
    expect(txFailed.status).toBe(503);
    expect(store.rows[4]?.reject_reason).toBe("rpc_tx_failed");
    solana.failTransfer = false;
    const txRetry = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.43" },
      body: JSON.stringify({ pubkey: burner3 }),
    });
    expect(txRetry.status).toBe(200);

    // 4. sendSignedTransfer throws AND status is "unknown" -> 503 (rpc_transfer_error) -> retry is 429
    const burner4 = await randomPubkey();
    solana.landThenThrow = true;
    solana.statusAfterThrow = "unknown";
    const unknownFail = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.44" },
      body: JSON.stringify({ pubkey: burner4 }),
    });
    expect(unknownFail.status).toBe(503);
    expect(store.rows[6]?.reject_reason).toBe("rpc_transfer_error");
    solana.landThenThrow = false;
    const unknownRetry = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.44" },
      body: JSON.stringify({ pubkey: burner4 }),
    });
    expect(unknownRetry.status).toBe(429);
  });

  it("N-a: concurrent /health calls share one in-flight RPC, log low-balance only on cache miss, and cache failures for 5s", async () => {
    let fakeNowMs = Date.parse("2026-12-21T15:00:00.000Z");
    const { baseUrl, solana, logger } = await startTestServer({
      initialBalanceLamports: 1 * LAMPORTS_PER_SOL, // low balance (< 2 SOL)
      policy: { healthCacheTtlMs: 15_000, healthErrorCacheTtlMs: 5_000 },
      now: () => fakeNowMs,
    });
    solana.balanceDelayMs = 25;

    // 5 concurrent /health requests -> only 1 RPC call and 1 low-balance warning
    const burst = await Promise.all(Array.from({ length: 5 }, () => fetch(`${baseUrl}/health`)));
    expect(burst.every((r) => r.status === 200)).toBe(true);
    expect(solana.balanceCallCount).toBe(1);

    // Another cached /health hit 5s later -> still 1 RPC call and still only 1 low-balance warning
    fakeNowMs += 5_000;
    const cachedHit = await fetch(`${baseUrl}/health`);
    expect(cachedHit.status).toBe(200);
    expect(solana.balanceCallCount).toBe(1);
    const lowWarnings = logger.entries.filter(
      (e) => e.level === "warn" && e.entry.event === "treasury_low_balance",
    );
    expect(lowWarnings).toHaveLength(1);

    // Expire success cache, make RPC fail -> error cached for 5s
    fakeNowMs += 11_000;
    solana.balanceDelayMs = 0;
    solana.failBalance = true;
    const err1 = await fetch(`${baseUrl}/health`);
    expect(err1.status).toBe(503);
    expect(solana.balanceCallCount).toBe(2);

    fakeNowMs += 2_000;
    solana.failBalance = false; // even if RPC recovered, still within 5s error cache
    const errCached = await fetch(`${baseUrl}/health`);
    expect(errCached.status).toBe(503);
    expect(solana.balanceCallCount).toBe(2);

    // Past 5s error cache -> retries RPC and recovers
    fakeNowMs += 4_000;
    const recovered = await fetch(`${baseUrl}/health`);
    expect(recovered.status).toBe(200);
    expect(solana.balanceCallCount).toBe(3);
  });

  it("N-b: sendSignedTransfer outer timeout allows 2x rpcTimeoutMs for send + confirm", async () => {
    const { baseUrl, solana } = await startTestServer({
      policy: { rpcTimeoutMs: 60 },
    });
    // Takes 85ms (> 1x rpcTimeoutMs, < 2x rpcTimeoutMs) -> must succeed
    solana.transferDelayMs = 85;
    const res = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.91" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(res.status).toBe(200);
  });

  it("S2: prevents double pay when transfer lands then throws (status unknown -> 503 then 429, 1 transfer)", async () => {
    const { baseUrl, solana, store } = await startTestServer({
      policy: { ipLimit: 5, pubkeyLimit: 1 },
    });
    solana.landThenThrow = true;
    solana.statusAfterThrow = "unknown";

    const burner = await randomPubkey();
    const first = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.31" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: "unavailable" });
    expect(store.rows[0]?.status).toBe("failed");
    expect(store.rows[0]?.reject_reason).toBe("rpc_transfer_error");
    expect(store.rows[0]?.tx_signature).toBeTruthy();

    // Second request for the same pubkey must be rate-limited (429) — never double-paid!
    solana.landThenThrow = false;
    const second = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.32" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(second.status).toBe(429);
    expect(solana.transfers).toHaveLength(1);
  });

  it("S2: recovers to 200 when transfer lands then throws and getSignatureStatuses shows confirmed", async () => {
    const { baseUrl, solana, store } = await startTestServer({
      policy: { ipLimit: 5, pubkeyLimit: 1 },
    });
    solana.landThenThrow = true;
    solana.statusAfterThrow = "confirmed";

    const burner = await randomPubkey();
    const first = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.33" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(first.status).toBe(200);
    expect(store.rows[0]?.status).toBe("confirmed");

    const second = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.34" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(second.status).toBe(429);
    expect(solana.transfers).toHaveLength(1);
  });

  it("S2 + N4: insufficient_treasury_balance (including rent-exempt floor) and rpc_balance_error free quota", async () => {
    const minRequired =
      DEFAULT_FAUCET_AMOUNT_LAMPORTS +
      DEFAULT_FEE_BUFFER_LAMPORTS +
      SOLANA_SYSTEM_ACCOUNT_RENT_EXEMPT_MINIMUM_LAMPORTS;

    const { baseUrl, store, solana } = await startTestServer({
      policy: { ipLimit: 1, pubkeyLimit: 1 },
      // Enough for amount + fee, but 1 lamport shy of rent-exempt floor -> 503
      initialBalanceLamports: minRequired - 1,
    });

    const burner = await randomPubkey();
    const belowRentRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(belowRentRes.status).toBe(503);
    expect(store.rows[0]?.status).toBe("failed");
    expect(store.rows[0]?.reject_reason).toBe("insufficient_treasury_balance");

    // Balance RPC error also frees quota
    solana.failBalance = true;
    const rpcBalRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(rpcBalRes.status).toBe(503);
    expect(store.rows[1]?.status).toBe("failed");
    expect(store.rows[1]?.reject_reason).toBe("rpc_balance_error");

    // Exact minimum balance (amount + fee + 890_880) succeeds because prior pre-send failures freed quota
    solana.failBalance = false;
    solana.balanceLamports = minRequired;
    const okRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(okRes.status).toBe(200);
    expect(store.rows[2]?.status).toBe("confirmed");
  });

  it("enforces per-pubkey rate limit across distinct IPs and resets after rolling window", async () => {
    let fakeNowMs = Date.parse("2026-12-21T10:00:00.000Z");
    const { baseUrl, solana } = await startTestServer({
      policy: { ipLimit: 10, pubkeyLimit: 1, rateLimitWindowSec: 600 },
      now: () => fakeNowMs,
    });

    const burner = await randomPubkey();

    const first = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.1" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(first.status).toBe(200);

    fakeNowMs += 100_000;
    const second = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.2" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(second.status).toBe(429);
    const secondBody = (await second.json()) as { error: string; retryAfterSec: number };
    expect(secondBody.error).toBe("rate_limited");
    expect(secondBody.retryAfterSec).toBe(500);

    fakeNowMs += 501_000;
    const third = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.3" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(third.status).toBe(200);
    expect(solana.transfers).toHaveLength(2);
  });

  it("S7: enforces FAUCET_GLOBAL_LIMIT across distinct IPs and pubkeys", async () => {
    const { baseUrl, solana } = await startTestServer({
      policy: { globalLimit: 3, ipLimit: 10, pubkeyLimit: 1, rateLimitWindowSec: 3600 },
    });

    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${baseUrl}/faucet`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `198.51.100.${100 + i}`,
        },
        body: JSON.stringify({ pubkey: await randomPubkey() }),
      });
      statuses.push(res.status);
    }

    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(solana.transfers).toHaveLength(3);
  });

  it("S7: buckets IPv6 addresses by /64 so rotating host bits share IP rate-limit quota", async () => {
    const { baseUrl, solana } = await startTestServer({
      policy: { ipLimit: 2, pubkeyLimit: 1 },
    });

    // Two different hosts in the same /64 -> both succeed
    const r1 = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "2001:db8:85a3:1::1" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    const r2 = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "2001:0db8:85a3:0001:abcd:ef01:2345:6789",
      },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    // Third host in the same /64 -> 429
    const r3 = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "2001:db8:85a3:1::dead:beef" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    // Different /64 -> 200
    const r4 = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "2001:db8:85a3:2::1" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });

    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([200, 200, 429, 200]);
    expect(solana.transfers).toHaveLength(3);
  });

  it("S4: in-memory IP token bucket sheds floods in front of Supabase", async () => {
    const { baseUrl, store, solana } = await startTestServer({
      policy: { ipLimit: 5, ipTokenBucketCapacity: 3, rateLimitWindowSec: 3600 },
    });
    // Force 503 so DB rate-limit cache isn't set; token bucket must still cap DB queries at 3.
    solana.failBalance = true;

    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${baseUrl}/faucet`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.200" },
        body: JSON.stringify({ pubkey: await randomPubkey() }),
      });
      statuses.push(res.status);
    }

    expect(statuses).toEqual([503, 503, 503, 429, 429, 429, 429, 429]);
    expect(store.queryCallCount).toBe(3);
  });

  it("S5: returns 503 when KeyedLock queue cap is exceeded or RPC hangs past timeout", async () => {
    // 1. KeyedLock queue cap
    let releaseStall!: () => void;
    const stallPromise = new Promise<void>((resolve) => {
      releaseStall = resolve;
    });
    const capped = await startTestServer({
      policy: { ipLimit: 10, ipTokenBucketCapacity: 20, lockMaxQueuePerKey: 2 },
    });
    let stalledOnce = false;
    capped.store.queryHook = async () => {
      if (!stalledOnce) {
        stalledOnce = true;
        await stallPromise;
      }
    };

    const reqs = await Promise.all(
      Array.from({ length: 4 }, async () => randomPubkey()),
    );
    const inFlight = reqs.map((pubkey) =>
      fetch(`${capped.baseUrl}/faucet`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.210" },
        body: JSON.stringify({ pubkey }),
      }),
    );

    // Wait briefly for the first request to stall inside the lock and excess requests to hit cap
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseStall();
    const cappedResults = await Promise.all(inFlight);
    const cappedStatuses = cappedResults.map((r) => r.status);
    expect(cappedStatuses.filter((s) => s === 503).length).toBeGreaterThanOrEqual(2);
    expect(cappedStatuses.filter((s) => s === 200)).toHaveLength(2);

    // 2. Time-boxed RPC call
    const timedOut = await startTestServer({
      policy: { rpcTimeoutMs: 40 },
    });
    timedOut.solana.hangBalance = true;
    const res = await fetch(`${timedOut.baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.211" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
  });

  it("returns 400 invalid_pubkey for malformed JSON, missing pubkey, or invalid base58", async () => {
    const { baseUrl, store } = await startTestServer({});

    const badPayloads = [
      "{not-json",
      JSON.stringify({}),
      JSON.stringify({ pubkey: "" }),
      JSON.stringify({ pubkey: "not-a-valid-solana-pubkey" }),
      JSON.stringify({ pubkey: "0OIl".repeat(11) }),
      JSON.stringify({ pubkey: ` ${await randomPubkey()} ` }),
    ];

    for (const payload of badPayloads) {
      const res = await fetch(`${baseUrl}/faucet`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_pubkey" });
    }

    expect(store.rows).toHaveLength(0);
  });

  it("N1: returns HTTP 413 payload_too_large cleanly for oversized request bodies", async () => {
    const { baseUrl } = await startTestServer({});
    const oversized = JSON.stringify({ pubkey: "a".repeat(8_000) });

    const res = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversized,
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "payload_too_large" });
  });

  it("N2 + N3: low-balance webhook is non-blocking and sets cooldown only after a successful send", async () => {
    let fakeNowMs = Date.parse("2026-12-21T12:00:00.000Z");
    const webhookCalls: Array<{ url: string; payload: LowBalanceAlertPayload }> = [];
    let failNextWebhook = true;
    let webhookDelayMs = 0;

    const { baseUrl, logger } = await startTestServer({
      initialBalanceLamports: 2_010_000_000,
      policy: {
        ipLimit: 10,
        pubkeyLimit: 1,
        lowBalanceThresholdLamports: 2_000_000_000,
        alertWebhookUrl: "https://hooks.example/alert",
        alertCooldownSec: 300,
      },
      now: () => fakeNowMs,
      webhookSender: async (url, payload) => {
        if (webhookDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, webhookDelayMs));
        }
        webhookCalls.push({ url, payload });
        if (failNextWebhook) {
          failNextWebhook = false;
          throw new Error("Simulated webhook 500");
        }
      },
    });

    // 1st drip: webhook fails -> cooldown must NOT be set
    const first = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(first.status).toBe(200);
    await flushAsync();
    expect(webhookCalls).toHaveLength(1);
    expect(
      logger.entries.some((e) => e.level === "error" && e.entry.event === "treasury_alert_webhook_failed"),
    ).toBe(true);

    // 2nd drip 5s later with a slow webhook -> response must NOT await the 200ms webhook, AND retry must fire!
    fakeNowMs += 5_000;
    webhookDelayMs = 200;
    const startMs = Date.now();
    const second = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    const elapsedMs = Date.now() - startMs;
    expect(second.status).toBe(200);
    expect(elapsedMs).toBeLessThan(150);

    // Let slow webhook finish successfully -> sets cooldown
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(webhookCalls).toHaveLength(2);

    // 3rd drip 10s later -> suppressed by 300s cooldown after successful send
    fakeNowMs += 10_000;
    webhookDelayMs = 0;
    const third = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(third.status).toBe(200);
    await flushAsync();
    expect(webhookCalls).toHaveLength(2);

    // 4th drip after cooldown expires -> fires again
    fakeNowMs += 301_000;
    const fourth = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(fourth.status).toBe(200);
    await flushAsync();
    expect(webhookCalls).toHaveLength(3);
  });

  it("S4 + N4: GET /health caches balance for 15s and reports treasury balance and ok flag", async () => {
    let fakeNowMs = Date.parse("2026-12-21T14:00:00.000Z");
    const { baseUrl, solana } = await startTestServer({
      initialBalanceLamports: 3 * LAMPORTS_PER_SOL,
      policy: { healthCacheTtlMs: 15_000 },
      now: () => fakeNowMs,
    });

    const first = await fetch(`${baseUrl}/health`);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true,
      treasuryPubkey: solana.treasuryPubkey,
      treasuryBalanceLamports: 3 * LAMPORTS_PER_SOL,
      treasuryBalanceSol: 3,
      lowBalance: false,
    });
    expect(solana.balanceCallCount).toBe(1);

    // 5s later: still served from 15s cache without hitting RPC
    fakeNowMs += 5_000;
    solana.balanceLamports = 1 * LAMPORTS_PER_SOL;
    const cached = await fetch(`${baseUrl}/health`);
    expect(cached.status).toBe(200);
    expect(((await cached.json()) as { treasuryBalanceLamports: number }).treasuryBalanceLamports).toBe(
      3 * LAMPORTS_PER_SOL,
    );
    expect(solana.balanceCallCount).toBe(1);

    // 16s later: cache expired -> fetches fresh low balance
    fakeNowMs += 11_000;
    const low = await fetch(`${baseUrl}/health`);
    expect(low.status).toBe(200);
    expect(await low.json()).toMatchObject({
      ok: true,
      treasuryBalanceLamports: 1 * LAMPORTS_PER_SOL,
      lowBalance: true,
    });
    expect(solana.balanceCallCount).toBe(2);

    // Below rent-exempt minimum after cache expiry -> 503 ok: false
    fakeNowMs += 16_000;
    solana.balanceLamports = DEFAULT_FAUCET_AMOUNT_LAMPORTS + DEFAULT_FEE_BUFFER_LAMPORTS;
    const belowRent = await fetch(`${baseUrl}/health`);
    expect(belowRent.status).toBe(503);
    expect(await belowRent.json()).toMatchObject({
      ok: false,
      lowBalance: true,
    });

    // RPC failure after cache expiry -> 503 ok: false
    fakeNowMs += 16_000;
    solana.failBalance = true;
    const rpcDown = await fetch(`${baseUrl}/health`);
    expect(rpcDown.status).toBe(503);
    expect(await rpcDown.json()).toMatchObject({
      ok: false,
      treasuryBalanceLamports: null,
      lowBalance: true,
    });
  });

  it("N6: returns 503 when Supabase is down and still returns 200 if markConfirmed fails after transfer", async () => {
    const { baseUrl, store, logger, solana } = await startTestServer({});

    // Supabase query outage -> 503
    store.failNextQuery = true;
    const outageRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.60" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(outageRes.status).toBe(503);
    expect(await outageRes.json()).toEqual({ error: "unavailable" });

    // markConfirmed failure after onchain transfer succeeded -> still 200 and logs confirm error
    store.failNextConfirm = true;
    const confirmFailRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.61" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(confirmFailRes.status).toBe(200);
    expect(solana.transfers).toHaveLength(1);
    expect(
      logger.entries.some((e) => e.level === "error" && e.entry.event === "faucet_store_confirm_failed"),
    ).toBe(true);
  });

  it("N5 + CORS: configures server timeouts/maxConnections and handles OPTIONS preflight", async () => {
    const { baseUrl, server } = await startTestServer({
      corsOrigins: ["https://snatchers.example", "http://localhost:3000"],
    });

    expect(server.requestTimeout).toBe(DEFAULT_SERVER_REQUEST_TIMEOUT_MS);
    expect(server.headersTimeout).toBe(DEFAULT_SERVER_HEADERS_TIMEOUT_MS);
    expect(server.maxConnections).toBe(DEFAULT_SERVER_MAX_CONNECTIONS);

    const allowedPreflight = await fetch(`${baseUrl}/faucet`, {
      method: "OPTIONS",
      headers: { origin: "https://snatchers.example" },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("access-control-allow-origin")).toBe(
      "https://snatchers.example",
    );
    expect(allowedPreflight.headers.get("vary")).toBe("Origin");

    const disallowedHealth = await fetch(`${baseUrl}/health`, {
      headers: { origin: "https://evil.example" },
    });
    expect(disallowedHealth.status).toBe(200);
    expect(disallowedHealth.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("Faucet config, keypair loader, crypto, and SupabaseFaucetStore", () => {
  it("normalizes IPv4 (including :port), IPv4-mapped IPv6, and buckets IPv6 to /64 before HMAC hashing", () => {
    expect(normalizeIp("203.0.113.5:54321")).toBe("203.0.113.5");
    expect(normalizeIp("[2001:db8:85a3:1::1]:443")).toBe("2001:0db8:85a3:0001::/64");
    expect(normalizeIp("[::ffff:203.0.113.5]:8080")).toBe("203.0.113.5");
    expect(hashIp("203.0.113.5:54321", "salt-a")).toBe(hashIp("203.0.113.5", "salt-a"));
    expect(normalizeIp("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(normalizeIp("::ffff:cb00:7105")).toBe("203.0.113.5");
    expect(normalizeIp("2001:db8:85a3:1::42")).toBe("2001:0db8:85a3:0001::/64");
    expect(normalizeIp("2001:0db8:85a3:0001:ffff:ffff:ffff:ffff%eth0")).toBe(
      "2001:0db8:85a3:0001::/64",
    );
    expect(hashIp("2001:db8:85a3:1::1", "salt-a")).toBe(
      hashIp("2001:db8:85a3:1:abcd::99", "salt-a"),
    );
    expect(hashIp("2001:db8:85a3:1::1", "salt-a")).not.toBe(
      hashIp("2001:db8:85a3:2::1", "salt-a"),
    );
    expect(hashIp("203.0.113.5", "salt-a")).not.toContain("203.0.113.5");
  });

  it("validates canonical base58 pubkeys and encodes base58 signatures accurately", async () => {
    const kp = await Keypair.generate();
    const valid = kp.publicKey.toBase58();
    expect(parseCanonicalPubkey(valid)?.toBase58()).toBe(valid);
    expect(encodeBase58(kp.publicKey.toBytes())).toBe(valid);
    expect(parseCanonicalPubkey("invalid")).toBeNull();
    expect(parseCanonicalPubkey(12345)).toBeNull();
  });

  it("parses FAUCET_CLIENT_IP_SOURCE and rejects invalid modes", () => {
    expect(parseClientIpSource(undefined)).toEqual({ kind: "socket" });
    expect(parseClientIpSource("socket")).toEqual({ kind: "socket" });
    expect(parseClientIpSource("cf-connecting-ip")).toEqual({ kind: "cf-connecting-ip" });
    expect(parseClientIpSource("fly-client-ip")).toEqual({ kind: "fly-client-ip" });
    expect(parseClientIpSource("xff:2")).toEqual({ kind: "xff", hopsFromRight: 2 });
    expect(() => parseClientIpSource("xff:0")).toThrow(/FAUCET_CLIENT_IP_SOURCE/);
    expect(() => parseClientIpSource("xff:abc")).toThrow(/FAUCET_CLIENT_IP_SOURCE/);
    expect(() => parseClientIpSource("true")).toThrow(/FAUCET_CLIENT_IP_SOURCE/);
  });

  it("N6: loads TREASURY_KEYPAIR from inline JSON or file path and never leaks secret bytes in errors", async () => {
    const generated = await Keypair.generate();
    const secretArray = Array.from(generated.secretKey);
    const jsonArray = JSON.stringify(secretArray);

    const fromInline = await loadTreasuryKeypair(jsonArray);
    expect(fromInline.publicKey.toBase58()).toBe(generated.publicKey.toBase58());

    const tempDir = mkdtempSync(join(tmpdir(), "snatchers-faucet-test-"));
    try {
      const keyFile = join(tempDir, "treasury.json");
      writeFileSync(keyFile, jsonArray, "utf8");
      const fromFile = await loadTreasuryKeypair(keyFile);
      expect(fromFile.publicKey.toBase58()).toBe(generated.publicKey.toBase58());
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }

    // Corrupt secret key with unmistakable sentinel pattern -> error must not leak any bytes
    const sentinel = [173, 222, 239, 190, 202, 254, 186, 190];
    const shortSecret = JSON.stringify(sentinel);
    try {
      await loadTreasuryKeypair(shortSecret);
      expect.unreachable("should have thrown");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toMatch(/64 bytes/);
      expect(msg).not.toContain("173,222");
      expect(msg).not.toContain(shortSecret);
    }

    const malformedJson = `[${sentinel.join(",")},broken`;
    try {
      await loadTreasuryKeypair(malformedJson);
      expect.unreachable("should have thrown");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toContain("173,222");
      expect(msg).not.toContain("239,190");
    }
  });

  it("loads env config reusing .env.example names with documented defaults", async () => {
    const generated = await Keypair.generate();
    const cfg = loadConfig({
      NEXT_PUBLIC_SOLANA_RPC_URL: "https://api.devnet.solana.com",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-secret",
      TREASURY_KEYPAIR: JSON.stringify(Array.from(generated.secretKey)),
      FAUCET_IP_HASH_SALT: "my-secret-salt",
    });

    expect(cfg.amountLamports).toBe(50_000_000);
    expect(cfg.rentExemptMinLamports).toBe(890_880);
    expect(cfg.rateLimitWindowSec).toBe(3600);
    expect(cfg.ipLimit).toBe(5);
    expect(cfg.pubkeyLimit).toBe(1);
    expect(cfg.globalLimit).toBe(200);
    expect(cfg.clientIpSource).toEqual({ kind: "socket" });
    expect(cfg.lowBalanceThresholdLamports).toBe(2_000_000_000);
    expect(cfg.corsOrigins).toEqual(["http://localhost:3000"]);
  });

  it("N6 + S5: SupabaseFaucetStore builds expected queries and createTimeoutFetch attaches AbortSignal", async () => {
    const recordedOps: Array<{ table: string; calls: Array<[string, ...unknown[]]> }> = [];

    const stubClient = {
      from(table: string) {
        const calls: Array<[string, ...unknown[]]> = [];
        const record = { table, calls };
        recordedOps.push(record);

        const builder: Record<string, unknown> = {};
        const chain = (method: string) => (...args: unknown[]) => {
          calls.push([method, ...args]);
          return builder;
        };

        builder.select = chain("select");
        builder.insert = chain("insert");
        builder.update = chain("update");
        builder.eq = chain("eq");
        builder.or = chain("or");
        builder.gte = chain("gte");
        builder.order = chain("order");
        builder.limit = chain("limit");
        builder.abortSignal = (signal: unknown) => {
          calls.push(["abortSignal", signal instanceof AbortSignal]);
          return builder;
        };
        builder.single = () => {
          calls.push(["single"]);
          return Promise.resolve({ data: { id: 42 }, error: null });
        };
        builder.then = (
          onFulfilled: (value: { data: Array<{ created_at: string }> | null; error: null }) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => {
          const isSelect = calls.some(([method]) => method === "select");
          const payload = isSelect
            ? { data: [{ created_at: "2026-12-21T11:00:00.000Z" }], error: null }
            : { data: null, error: null };
          return Promise.resolve(payload).then(onFulfilled, onRejected);
        };

        return builder;
      },
    } as unknown as SupabaseClient<Database>;

    const store = new SupabaseFaucetStore("https://stub.supabase.co", "stub-key", {
      client: stubClient,
    });

    const claims = await store.getRecentActiveClaims({
      ipHash: "hash-abc",
      burnerPubkey: "pubkey-xyz",
      sinceIso: "2026-12-21T10:00:00.000Z",
      ipLimit: 5,
      pubkeyLimit: 1,
      globalLimit: 200,
    });

    expect(claims.ipClaimTimestampsMs).toHaveLength(1);
    expect(claims.pubkeyClaimTimestampsMs).toHaveLength(1);
    expect(claims.globalClaimTimestampsMs).toHaveLength(1);
    expect(recordedOps).toHaveLength(3);
    expect(recordedOps.every((op) => op.table === "faucet_log")).toBe(true);
    expect(recordedOps[0]?.calls).toEqual([
      ["select", "created_at"],
      ["eq", "ip_hash", "hash-abc"],
      ["or", QUOTA_COUNTING_OR_FILTER],
      ["gte", "created_at", "2026-12-21T10:00:00.000Z"],
      ["order", "created_at", { ascending: false }],
      ["limit", 5],
      ["abortSignal", true],
    ]);
    expect(recordedOps[1]?.calls).toEqual([
      ["select", "created_at"],
      ["eq", "burner_pubkey", "pubkey-xyz"],
      ["or", QUOTA_COUNTING_OR_FILTER],
      ["gte", "created_at", "2026-12-21T10:00:00.000Z"],
      ["order", "created_at", { ascending: false }],
      ["limit", 1],
      ["abortSignal", true],
    ]);
    expect(recordedOps[2]?.calls).toEqual([
      ["select", "created_at"],
      ["or", QUOTA_COUNTING_OR_FILTER],
      ["gte", "created_at", "2026-12-21T10:00:00.000Z"],
      ["order", "created_at", { ascending: false }],
      ["limit", 200],
      ["abortSignal", true],
    ]);

    const id = await store.insertPending({
      burnerPubkey: "pubkey-xyz",
      amountLamports: 50_000_000,
      ipHash: "hash-abc",
      createdAtIso: "2026-12-21T11:30:00.000Z",
    });
    expect(id).toBe(42);

    await store.attachPendingSignature({ id: 42, txSignature: "sig-123" });
    await store.markConfirmed({
      id: 42,
      txSignature: "sig-123",
      treasuryBalanceLamports: 4_000_000_000,
    });
    await store.markFailed({
      id: 42,
      rejectReason: "rpc_transfer_error",
      treasuryBalanceLamports: 4_000_000_000,
    });
    await store.insertRejected({
      burnerPubkey: "pubkey-xyz",
      amountLamports: 50_000_000,
      ipHash: "hash-abc",
      rejectReason: "rate_limited_ip",
      createdAtIso: "2026-12-21T11:31:00.000Z",
    });

    expect(recordedOps[4]?.calls).toEqual([
      ["update", { tx_signature: "sig-123" }],
      ["eq", "id", 42],
      ["abortSignal", true],
    ]);
    expect(recordedOps[5]?.calls).toEqual([
      [
        "update",
        {
          status: "confirmed",
          tx_signature: "sig-123",
          treasury_balance_lamports: 4_000_000_000,
        },
      ],
      ["eq", "id", 42],
      ["abortSignal", true],
    ]);
    expect(recordedOps[6]?.calls).toEqual([
      [
        "update",
        {
          status: "failed",
          reject_reason: "rpc_transfer_error",
          treasury_balance_lamports: 4_000_000_000,
        },
      ],
      ["eq", "id", 42],
      ["abortSignal", true],
    ]);

    // Verify timeout fetch attaches an AbortSignal
    let seenSignal: AbortSignal | null | undefined;
    const timeoutFetch = createTimeoutFetch(5_000, async (_input, init) => {
      seenSignal = init?.signal;
      return new Response("ok");
    });
    await timeoutFetch("https://stub.supabase.co/rest/v1/faucet_log");
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });

  it("F2: SupabaseFaucetStore disables GET retries and rejects hanging server within ~1.5x timeout", async () => {
    const sockets = new Set<Socket>();
    let requestCount = 0;
    const hangingServer = createRawHttpServer(() => {
      requestCount += 1;
      // Intentionally never respond to verify timeout without PostgREST retries
    });
    hangingServer.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });

    await new Promise<void>((resolve) => hangingServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = hangingServer.address() as AddressInfo;

    try {
      const timeoutMs = 150;
      const store = new SupabaseFaucetStore(`http://127.0.0.1:${port}`, "stub-service-key", {
        timeoutMs,
      });

      const startMs = Date.now();
      await expect(
        store.getRecentActiveClaims({
          ipHash: "hash-hang",
          burnerPubkey: "pubkey-hang",
          sinceIso: "2026-12-21T10:00:00.000Z",
          ipLimit: 5,
          pubkeyLimit: 1,
          globalLimit: 200,
        }),
      ).rejects.toThrow(/Supabase .* query failed/);
      const elapsedMs = Date.now() - startMs;

      // Must reject promptly without supabase-js 1s/2s/4s retry backoff
      expect(elapsedMs).toBeLessThan(timeoutMs * 1.5 + 80);
      // 3 parallel queries (ip, pubkey, global), 0 retries
      expect(requestCount).toBeLessThanOrEqual(3);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => hangingServer.close(() => resolve()));
    }
  });
});
