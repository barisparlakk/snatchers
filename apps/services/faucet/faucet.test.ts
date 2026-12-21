import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  LowBalanceAlertMonitor,
  type Logger,
  type LowBalanceAlertPayload,
} from "./alerts.js";
import {
  DEFAULT_FAUCET_AMOUNT_LAMPORTS,
  DEFAULT_FEE_BUFFER_LAMPORTS,
  DEFAULT_IP_LIMIT,
  DEFAULT_LOW_BALANCE_LAMPORTS,
  DEFAULT_PUBKEY_LIMIT,
  DEFAULT_RATE_LIMIT_WINDOW_SEC,
  loadConfig,
  loadTreasuryKeypair,
  type FaucetPolicyConfig,
} from "./config.js";
import { hashIp, normalizeIp, parseCanonicalPubkey } from "./crypto.js";
import { createFaucetServer } from "./http.js";
import { FaucetService } from "./service.js";
import type { SolanaTransferClient } from "./solana.js";
import type {
  FaucetLogStatus,
  FaucetStore,
  InsertPendingInput,
  InsertRejectedInput,
  MarkConfirmedInput,
  MarkFailedInput,
  RecentClaimsQuery,
  RecentClaimsResult,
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

  async getRecentActiveClaims(query: RecentClaimsQuery): Promise<RecentClaimsResult> {
    if (this.failNextQuery) {
      this.failNextQuery = false;
      throw new Error("Simulated Supabase outage");
    }
    const sinceMs = Date.parse(query.sinceIso);
    const ipClaimTimestampsMs: number[] = [];
    const pubkeyClaimTimestampsMs: number[] = [];

    for (const row of this.rows) {
      if (row.status !== "pending" && row.status !== "confirmed") {
        continue;
      }
      const createdMs = Date.parse(row.created_at);
      if (createdMs < sinceMs) {
        continue;
      }
      if (row.ip_hash === query.ipHash) {
        ipClaimTimestampsMs.push(createdMs);
      }
      if (row.burner_pubkey === query.burnerPubkey) {
        pubkeyClaimTimestampsMs.push(createdMs);
      }
    }

    ipClaimTimestampsMs.sort((a, b) => a - b);
    pubkeyClaimTimestampsMs.sort((a, b) => a - b);
    return { ipClaimTimestampsMs, pubkeyClaimTimestampsMs };
  }

  async insertPending(input: InsertPendingInput): Promise<number> {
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

  async markConfirmed(input: MarkConfirmedInput): Promise<void> {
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
  failBalance = false;
  failTransfer = false;
  transferDelayMs = 0;
  readonly transfers: Array<{ recipientPubkey: string; amountLamports: number; signature: string }> =
    [];
  private txCounter = 0;

  constructor(treasuryPubkey: string, initialBalanceLamports = 10 * LAMPORTS_PER_SOL) {
    this.treasuryPubkey = treasuryPubkey;
    this.balanceLamports = initialBalanceLamports;
  }

  async getTreasuryBalanceLamports(): Promise<number> {
    if (this.failBalance) {
      throw new Error("Simulated RPC balance failure");
    }
    return this.balanceLamports;
  }

  async transferLamports(recipientPubkey: string, amountLamports: number): Promise<string> {
    if (this.transferDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.transferDelayMs));
    }
    if (this.failTransfer) {
      throw new Error("Simulated RPC sendAndConfirm failure");
    }
    this.txCounter += 1;
    this.balanceLamports = Math.max(0, this.balanceLamports - amountLamports - 5_000);
    const signature = `fake_tx_sig_${this.txCounter}_${recipientPubkey.slice(0, 8)}`;
    this.transfers.push({ recipientPubkey, amountLamports, signature });
    return signature;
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
    rateLimitWindowSec: DEFAULT_RATE_LIMIT_WINDOW_SEC,
    ipLimit: DEFAULT_IP_LIMIT,
    pubkeyLimit: DEFAULT_PUBKEY_LIMIT,
    ipHashSalt: "test-server-salt-do-not-use-in-prod",
    lowBalanceThresholdLamports: DEFAULT_LOW_BALANCE_LAMPORTS,
    alertWebhookUrl: null,
    alertCooldownSec: 300,
    ...overrides,
  };
}

const openServers: Array<{ close: (cb: () => void) => void }> = [];

async function randomPubkey(): Promise<string> {
  return (await Keypair.generate()).publicKey.toBase58();
}

async function startTestServer(options: {
  policy?: Partial<FaucetPolicyConfig>;
  initialBalanceLamports?: number;
  corsOrigins?: string[];
  trustProxy?: boolean;
  now?: () => number;
  webhookCalls?: Array<{ url: string; payload: LowBalanceAlertPayload }>;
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
    webhookSender: async (url, payload) => {
      webhookCalls.push({ url, payload });
    },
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
    trustProxy: options.trustProxy ?? true,
    logger,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  openServers.push(server);
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return { baseUrl, store, solana, logger, service, policy, webhookCalls };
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
  it("abuse test: 20 rapid sequential requests from one IP are rate-limited with 429 after the IP limit", async () => {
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

    // Audit trail records 5 confirmed + 15 rejected rows and never stores raw IP.
    expect(store.rows.filter((r) => r.status === "confirmed")).toHaveLength(ipLimit);
    expect(store.rows.filter((r) => r.status === "rejected")).toHaveLength(20 - ipLimit);
    expect(store.rows.every((r) => r.ip_hash !== "198.51.100.42")).toBe(true);
    expect(store.rows.every((r) => r.amount_lamports === 50_000_000)).toBe(true);
  });

  it("abuse test (concurrent burst): 20 simultaneous requests from one IP cannot bypass the limit", async () => {
    const ipLimit = 4;
    const { baseUrl, solana } = await startTestServer({
      policy: { ipLimit, pubkeyLimit: 1 },
    });
    solana.transferDelayMs = 15;

    const burners = await Promise.all(Array.from({ length: 20 }, () => randomPubkey()));
    const responses = await Promise.all(
      burners.map((burner) =>
        fetch(`${baseUrl}/faucet`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.77",
          },
          body: JSON.stringify({ pubkey: burner }),
        }),
      ),
    );

    const statusCodes = responses.map((r) => r.status);
    expect(statusCodes.filter((s) => s === 200)).toHaveLength(ipLimit);
    expect(statusCodes.filter((s) => s === 429)).toHaveLength(20 - ipLimit);
    expect(solana.transfers).toHaveLength(ipLimit);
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

    // Same pubkey from a different IP 100s later -> 429 with ~500s retryAfterSec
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

    // Advance past the 600s rolling window -> allowed again
    fakeNowMs += 501_000;
    const third = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.3" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(third.status).toBe(200);
    expect(solana.transfers).toHaveLength(2);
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

  it("returns 503 unavailable when treasury is empty or RPC fails, without burning rate-limit quota", async () => {
    const { baseUrl, store, solana } = await startTestServer({
      policy: { ipLimit: 1, pubkeyLimit: 1 },
      initialBalanceLamports: 10_000, // below 0.05 SOL + fee buffer
    });

    const burner = await randomPubkey();
    const emptyRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(emptyRes.status).toBe(503);
    expect(await emptyRes.json()).toEqual({ error: "unavailable" });
    expect(store.rows[0]?.status).toBe("failed");
    expect(store.rows[0]?.reject_reason).toBe("insufficient_treasury_balance");

    // Top up treasury, simulate RPC transfer error -> still 503 and still does not consume quota
    solana.balanceLamports = 5 * LAMPORTS_PER_SOL;
    solana.failTransfer = true;

    const rpcErrRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(rpcErrRes.status).toBe(503);
    expect(await rpcErrRes.json()).toEqual({ error: "unavailable" });
    expect(store.rows[1]?.status).toBe("failed");
    expect(store.rows[1]?.reject_reason).toBe("rpc_transfer_error");

    // Recover RPC -> same IP and pubkey succeed because previous failed attempts didn't consume quota
    solana.failTransfer = false;
    const okRes = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
      body: JSON.stringify({ pubkey: burner }),
    });
    expect(okRes.status).toBe(200);
    expect(store.rows[2]?.status).toBe("confirmed");
  });

  it("logs a structured warning and calls optional webhook (with cooldown) when balance falls below 2 SOL", async () => {
    let fakeNowMs = Date.parse("2026-12-21T12:00:00.000Z");
    const webhookCalls: Array<{ url: string; payload: LowBalanceAlertPayload }> = [];

    const { baseUrl, logger } = await startTestServer({
      initialBalanceLamports: 2_010_000_000, // 2.01 SOL -> drops below 2.0 SOL after first 0.05 SOL drip
      policy: {
        ipLimit: 5,
        pubkeyLimit: 1,
        lowBalanceThresholdLamports: 2_000_000_000,
        alertWebhookUrl: "https://hooks.example/alert",
        alertCooldownSec: 300,
      },
      now: () => fakeNowMs,
      webhookCalls,
    });

    const first = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(first.status).toBe(200);

    const lowBalanceWarnings = () =>
      logger.entries.filter(
        (e) => e.level === "warn" && e.entry.event === "treasury_low_balance",
      );

    expect(lowBalanceWarnings()).toHaveLength(1);
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0]?.url).toBe("https://hooks.example/alert");
    expect(webhookCalls[0]?.payload.balanceLamports).toBeLessThan(2_000_000_000);

    // Second drip 10s later -> warning logged again, webhook suppressed by 300s cooldown
    fakeNowMs += 10_000;
    const second = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(second.status).toBe(200);
    expect(lowBalanceWarnings()).toHaveLength(2);
    expect(webhookCalls).toHaveLength(1);

    // Third drip after cooldown expires -> webhook fires again
    fakeNowMs += 301_000;
    const third = await fetch(`${baseUrl}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.50" },
      body: JSON.stringify({ pubkey: await randomPubkey() }),
    });
    expect(third.status).toBe(200);
    expect(webhookCalls).toHaveLength(2);
  });

  it("reports treasury balance and ok flag on GET /health", async () => {
    const { baseUrl, solana } = await startTestServer({
      initialBalanceLamports: 3 * LAMPORTS_PER_SOL,
    });

    const healthy = await fetch(`${baseUrl}/health`);
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toMatchObject({
      ok: true,
      treasuryPubkey: solana.treasuryPubkey,
      treasuryBalanceLamports: 3 * LAMPORTS_PER_SOL,
      treasuryBalanceSol: 3,
      lowBalance: false,
    });

    solana.balanceLamports = 1 * LAMPORTS_PER_SOL;
    const low = await fetch(`${baseUrl}/health`);
    expect(low.status).toBe(200);
    expect(await low.json()).toMatchObject({
      ok: true,
      treasuryBalanceLamports: 1 * LAMPORTS_PER_SOL,
      lowBalance: true,
    });

    solana.balanceLamports = 0;
    const empty = await fetch(`${baseUrl}/health`);
    expect(empty.status).toBe(503);
    expect(await empty.json()).toMatchObject({
      ok: false,
      treasuryBalanceLamports: 0,
      lowBalance: true,
    });

    solana.failBalance = true;
    const rpcDown = await fetch(`${baseUrl}/health`);
    expect(rpcDown.status).toBe(503);
    expect(await rpcDown.json()).toMatchObject({
      ok: false,
      treasuryBalanceLamports: null,
      lowBalance: true,
    });
  });

  it("enforces CORS allow-list and handles OPTIONS preflight", async () => {
    const { baseUrl } = await startTestServer({
      corsOrigins: ["https://snatchers.example", "http://localhost:3000"],
    });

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

describe("Faucet config, keypair loader, and crypto helpers", () => {
  it("normalizes IPv4-mapped IPv6 addresses and produces salted HMAC hashes", () => {
    expect(normalizeIp("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(hashIp("::ffff:203.0.113.5", "salt-a")).toBe(hashIp("203.0.113.5", "salt-a"));
    expect(hashIp("203.0.113.5", "salt-a")).not.toBe(hashIp("203.0.113.5", "salt-b"));
    expect(hashIp("203.0.113.5", "salt-a")).not.toContain("203.0.113.5");
  });

  it("validates canonical base58 pubkeys", async () => {
    const kp = await Keypair.generate();
    const valid = kp.publicKey.toBase58();
    expect(parseCanonicalPubkey(valid)?.toBase58()).toBe(valid);
    expect(parseCanonicalPubkey("invalid")).toBeNull();
    expect(parseCanonicalPubkey(12345)).toBeNull();
  });

  it("loads TREASURY_KEYPAIR from inline JSON array and from file path without leaking secret bytes", async () => {
    const generated = await Keypair.generate();
    const jsonArray = JSON.stringify(Array.from(generated.secretKey));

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

    await expect(loadTreasuryKeypair("[1,2,3]")).rejects.toThrow(/64 bytes/);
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
    expect(cfg.rateLimitWindowSec).toBe(3600);
    expect(cfg.ipLimit).toBe(5);
    expect(cfg.pubkeyLimit).toBe(1);
    expect(cfg.lowBalanceThresholdLamports).toBe(2_000_000_000);
    expect(cfg.corsOrigins).toEqual(["http://localhost:3000"]);
  });
});
