import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnchorProvider, BN, type Idl, Program, Wallet } from "@coral-xyz/anchor";
import {
  DELEGATION_PROGRAM_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { SessionTokenManager } from "@magicblock-labs/gum-sdk";
import {
  type AccountInfo,
  type Commitment,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionConfirmationStatus,
  type TransactionInstruction,
} from "@solana/web3.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_ROOT = path.resolve(__dirname, "..");

const IDL_PATH = path.join(SPIKE_ROOT, "target", "idl", "sp1_pos.json");
const SO_PATH = path.join(SPIKE_ROOT, "target", "deploy", "sp1_pos.so");
const PROGRAM_KEYPAIR_PATH = path.join(SPIKE_ROOT, "target", "deploy", "sp1_pos-keypair.json");
const LIB_RS_PATH = path.join(SPIKE_ROOT, "programs", "sp1-pos", "src", "lib.rs");

const POS_SEED = Buffer.from("pos");
const SESSION_TOKEN_SEED = Buffer.from("session_token_v2");
const LOCALNET_VALIDATOR = new PublicKey("mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev");
const DEVNET_EU_VALIDATOR = new PublicKey("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e");

// Arena bounds matching docs/GAME_DESIGN.md (1920x1280, step = 20px @ 10Hz = 200px/s).
const ARENA_MIN_X = 100;
const ARENA_MAX_X = 1800;
const ARENA_MIN_Y = 100;
const ARENA_ROWS = 55;
const ARENA_STEP = 20;

const COMMITMENT_RANK: Record<string, number> = {
  processed: 0,
  confirmed: 1,
  finalized: 2,
};

interface BenchConfig {
  env: "local" | "devnet";
  l1RpcUrl: string;
  l1WsUrl: string;
  erRpcUrl: string;
  erWsUrl: string;
  routerRpcUrl: string | null;
  erValidator: PublicKey | null;
  walletPath: string;
  clients: number;
  rateHz: number;
  durationSec: number;
  deploy: boolean;
  undelegate: boolean;
  sessionMode: "session" | "direct";
  commitment: Commitment;
  outPath: string;
}

interface DecodedPos {
  authority: PublicKey;
  x: number;
  y: number;
  seq: bigint;
  lastSlot: bigint;
}

interface ManagedClient {
  index: number;
  authority: Keypair;
  sessionSigner: Keypair;
  posPda: PublicKey;
  sessionTokenPda: PublicKey;
  fundingAttempted: boolean;
  delegated: boolean;
}

interface PeerObservation {
  latencyMs: number;
  late: boolean;
}

interface PendingMove {
  tick: number;
  x: number;
  y: number;
  sentAtMs: number;
  signature: string | null;
  sendError: string | null;
  txConfirmed: boolean;
  txOnchainErr: string | null;
  selfObserved: boolean;
  selfEchoLatencyMs: number | null;
  selfArrivedLate: boolean;
  peerObservedBy: Map<number, PeerObservation>;
}

interface ClientRuntime {
  index: number;
  authority: Keypair;
  sessionSigner: Keypair;
  posPda: PublicKey;
  sessionTokenPda: PublicKey;
  wsConn: Connection;
  subIds: number[];
  initialSeq: bigint;
  finalSeq: bigint;
  sentCount: number;
  sendErrors: number;
  sendErrorSamples: string[];
  pendingByCoord: Map<string, PendingMove>;
  pendingOrder: PendingMove[];
  highestSelfTick: number;
  highestPeerTickFrom: Map<number, number>;
  firstObservedSlot: bigint | null;
  firstObservedAtMs: number | null;
  lastObservedSlot: bigint | null;
  lastObservedAtMs: number | null;
}

interface SlotSample {
  tMs: number;
  rttMs: number;
  slot: number;
}

interface Percentiles {
  count: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
}

interface DelegationStatusResponse {
  isDelegated: boolean;
  fqdn?: string;
}

interface ClientCleanupResult {
  client: number;
  authority: string;
  posPda: string;
  wasDelegatedOnL1: boolean;
  undelegateSignature: string | null;
  undelegatedOnL1: boolean;
  undelegateError: string | null;
  preSweepBalanceLamports: number;
  sweepFeeLamports: number;
  recoveredLamports: number;
  unrecoveredLamports: number;
  sweepSignature: string | null;
  sweepError: string | null;
}

interface CleanupSummary {
  undelegateEnabled: boolean;
  undelegatedClients: number;
  undelegationFailedClients: number;
  totalRecoveredLamports: number;
  totalUnrecoveredLamports: number;
  clients: ClientCleanupResult[];
}

function meetsCommitment(
  status: TransactionConfirmationStatus | null | undefined,
  target: Commitment,
): boolean {
  if (!status) return false;
  const statusRank = COMMITMENT_RANK[status];
  const targetRank = COMMITMENT_RANK[target];
  if (statusRank === undefined || targetRank === undefined) return false;
  return statusRank >= targetRank;
}

function expandHome(filePath: string): string {
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function deriveWsUrl(httpUrl: string, localPortOffset: boolean): string {
  const url = new URL(httpUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (localPortOffset && url.port) {
    url.port = String(Number(url.port) + 1);
  }
  return url.toString().replace(/\/$/, "");
}

function parseArgs(argv: string[]): BenchConfig {
  const args = new Map<string, string>();
  const flags = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--" || !token.startsWith("--")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      args.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args.set(key, next);
        i++;
      } else {
        flags.add(key);
      }
    }
  }

  const rawEnv = args.get("env") ?? process.env.SP1_ENV ?? "local";
  if (rawEnv !== "local" && rawEnv !== "devnet") {
    throw new Error(`Invalid --env "${rawEnv}". Expected "local" or "devnet".`);
  }
  const env = rawEnv;

  const l1RpcUrl =
    args.get("l1-rpc") ??
    process.env.L1_RPC_URL ??
    (env === "local" ? "http://127.0.0.1:8899" : "https://rpc.magicblock.app/devnet");

  const l1WsUrl =
    args.get("l1-ws") ?? process.env.L1_WS_URL ?? deriveWsUrl(l1RpcUrl, env === "local");

  const routerRpcUrl =
    args.get("router") ??
    process.env.ROUTER_RPC_URL ??
    (env === "devnet" ? "https://devnet-router.magicblock.app" : null);

  const erRpcUrl =
    args.get("er-rpc") ??
    process.env.ER_RPC_URL ??
    (env === "local" ? "http://127.0.0.1:7799" : "https://devnet-eu.magicblock.app");

  const erWsUrl =
    args.get("er-ws") ?? process.env.ER_WS_URL ?? deriveWsUrl(erRpcUrl, env === "local");

  const rawValidator =
    args.get("validator") ??
    process.env.ER_VALIDATOR ??
    (env === "local" ? LOCALNET_VALIDATOR.toBase58() : DEVNET_EU_VALIDATOR.toBase58());
  const erValidator = rawValidator ? new PublicKey(rawValidator) : null;

  const walletPath = expandHome(
    args.get("wallet") ?? process.env.WALLET_PATH ?? "~/.config/solana/id.json",
  );

  const clients = Number(args.get("clients") ?? process.env.SP1_CLIENTS ?? "3");
  const rateHz = Number(args.get("rate") ?? process.env.SP1_RATE_HZ ?? "10");
  const durationSec = Number(args.get("duration") ?? process.env.SP1_DURATION_SEC ?? "120");

  const deploy = flags.has("deploy") || process.env.SP1_DEPLOY === "1";
  const undelegate = !flags.has("skip-undelegate") && process.env.SP1_SKIP_UNDELEGATE !== "1";

  const rawSessionMode = args.get("session-mode") ?? process.env.SP1_SESSION_MODE ?? "session";
  if (rawSessionMode !== "session" && rawSessionMode !== "direct") {
    throw new Error(`Invalid --session-mode "${rawSessionMode}". Expected "session" or "direct".`);
  }

  const rawCommitment = args.get("commitment") ?? process.env.SP1_COMMITMENT ?? "confirmed";
  if (
    rawCommitment !== "processed" &&
    rawCommitment !== "confirmed" &&
    rawCommitment !== "finalized"
  ) {
    throw new Error(`Invalid --commitment "${rawCommitment}".`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = path.resolve(
    SPIKE_ROOT,
    args.get("out") ?? process.env.SP1_OUT ?? path.join("results", `sp1-${env}-${stamp}.json`),
  );

  return {
    env,
    l1RpcUrl,
    l1WsUrl,
    erRpcUrl,
    erWsUrl,
    routerRpcUrl,
    erValidator,
    walletPath,
    clients,
    rateHz,
    durationSec,
    deploy,
    undelegate,
    sessionMode: rawSessionMode,
    commitment: rawCommitment,
    outPath,
  };
}

function loadKeypair(filePath: string): Keypair {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function readRustDeclareId(): string {
  const src = fs.readFileSync(LIB_RS_PATH, "utf8");
  const match = src.match(/declare_id!\(\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"\s*\)/);
  if (!match) {
    throw new Error(`Could not find declare_id!(...) in ${LIB_RS_PATH}`);
  }
  return match[1];
}

function ensureBuildArtifacts(config: BenchConfig): void {
  const missingIdl = !fs.existsSync(IDL_PATH);
  const missingDeployArtifacts =
    config.deploy && (!fs.existsSync(SO_PATH) || !fs.existsSync(PROGRAM_KEYPAIR_PATH));

  if (!missingIdl && !missingDeployArtifacts) {
    return;
  }

  if (!config.deploy && missingIdl) {
    throw new Error(
      `IDL not found at ${IDL_PATH}. Build the program first (pnpm run build:program) or re-run with --deploy.`,
    );
  }

  console.log("[setup] Building sp1_pos program with Anchor...");
  execFileSync("anchor", ["build", "--tools-version", "v1.52", "--arch", "v0"], {
    cwd: SPIKE_ROOT,
    stdio: "inherit",
  });
}

function loadIdl(): Idl {
  if (!fs.existsSync(IDL_PATH)) {
    throw new Error(
      `IDL not found at ${IDL_PATH}. Build the program first: pnpm run build:program`,
    );
  }
  return JSON.parse(fs.readFileSync(IDL_PATH, "utf8")) as Idl;
}

function assertProgramIdConsistency(idl: Idl, requireDeployKeypair: boolean): void {
  const idlAddress = idl.address;
  const rustDeclareId = readRustDeclareId();

  if (idlAddress !== rustDeclareId) {
    throw new Error(
      `Program ID mismatch:\n` +
        `  IDL address (${IDL_PATH})       : ${idlAddress}\n` +
        `  Rust declare_id! (${LIB_RS_PATH}): ${rustDeclareId}\n` +
        `Rebuild the program with 'pnpm run build:program' so IDL and Rust agree.`,
    );
  }

  if (requireDeployKeypair) {
    if (!fs.existsSync(PROGRAM_KEYPAIR_PATH)) {
      throw new Error(
        `Deploy keypair not found at ${PROGRAM_KEYPAIR_PATH}. Build the program first: pnpm run build:program`,
      );
    }
    const deployKeypairPubkey = loadKeypair(PROGRAM_KEYPAIR_PATH).publicKey.toBase58();
    if (deployKeypairPubkey !== idlAddress || deployKeypairPubkey !== rustDeclareId) {
      throw new Error(
        `Program ID mismatch before deploy:\n` +
          `  deploy keypair (${PROGRAM_KEYPAIR_PATH}): ${deployKeypairPubkey}\n` +
          `  IDL address (${IDL_PATH})               : ${idlAddress}\n` +
          `  Rust declare_id! (${LIB_RS_PATH})       : ${rustDeclareId}\n` +
          `Run 'anchor keys sync && pnpm run build:program' (or restore the expected deploy keypair) so all three agree before deploying.`,
      );
    }
  }
}

function decodePos(data: Buffer): DecodedPos {
  // Layout: 8-byte discriminator | 32-byte authority | u16 x | u16 y | u64 seq | u64 last_slot
  if (data.length < 60) {
    throw new Error(`Unexpected Pos account length: ${data.length}`);
  }
  return {
    authority: new PublicKey(data.subarray(8, 40)),
    x: data.readUInt16LE(40),
    y: data.readUInt16LE(42),
    seq: data.readBigUInt64LE(44),
    lastSlot: data.readBigUInt64LE(52),
  };
}

function coordForTick(clientIndex: number, tick: number): { x: number; y: number } {
  // Serpentine path inside 1920x1280 where every consecutive tick (including row
  // transitions and vertical turnarounds) moves by an exact 20 px step (200 px/s @ 10 Hz).
  // Each client gets a distinct y sub-offset (clientIndex % 20) and visits
  // 86 * 55 = 4,730 unique (x, y) coordinates before repeating.
  const cols = Math.floor((ARENA_MAX_X - ARENA_MIN_X) / ARENA_STEP) + 1;
  const row = Math.floor(tick / cols);
  const colInRow = tick % cols;
  const col = row % 2 === 0 ? colInRow : cols - 1 - colInRow;
  const yPeriod = 2 * (ARENA_ROWS - 1);
  const yPhase = row % yPeriod;
  const yRow = yPhase < ARENA_ROWS ? yPhase : yPeriod - yPhase;
  const x = ARENA_MIN_X + col * ARENA_STEP;
  const y = ARENA_MIN_Y + (clientIndex % ARENA_STEP) + yRow * ARENA_STEP;
  return { x, y };
}

function computePercentiles(samples: number[]): Percentiles {
  if (samples.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p: number): number => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(2)),
    p50: pick(50),
    p95: pick(95),
    p99: pick(99),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
    mean: Number((sum / sorted.length).toFixed(2)),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sampleSlot(connection: Connection, commitment: Commitment): Promise<SlotSample> {
  const sendMs = performance.now();
  const slot = await connection.getSlot(commitment);
  const recvMs = performance.now();
  return {
    tMs: (sendMs + recvMs) / 2,
    rttMs: recvMs - sendMs,
    slot,
  };
}

async function confirmErSignature(
  erConnection: Connection,
  signature: string,
  commitment: Commitment,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const {
      value: [status],
    } = await erConnection.getSignatureStatuses([signature]);
    if (status?.err) {
      throw new Error(`ER tx ${signature} failed: ${JSON.stringify(status.err)}`);
    }
    if (meetsCommitment(status?.confirmationStatus, commitment)) {
      return;
    }
    await sleep(50);
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for ER tx ${signature} to reach "${commitment}"`,
  );
}

async function waitForPosAtCommitment(
  erConnection: Connection,
  posPda: PublicKey,
  commitment: Commitment,
  minSeq: bigint,
  expectedX: number,
  expectedY: number,
  timeoutMs = 10_000,
): Promise<DecodedPos> {
  const deadline = Date.now() + timeoutMs;
  let lastSeen: DecodedPos | null = null;
  while (Date.now() < deadline) {
    const info = await erConnection.getAccountInfo(posPda, commitment);
    if (info && info.data.length >= 60) {
      const pos = decodePos(info.data);
      lastSeen = pos;
      if (pos.seq >= minSeq && pos.x === expectedX && pos.y === expectedY) {
        return pos;
      }
    }
    await sleep(50);
  }
  throw new Error(
    `Timed out waiting for Pos ${posPda.toBase58()} at "${commitment}" to reach seq>=${minSeq} (${expectedX},${expectedY}); last seen=${lastSeen ? `seq=${lastSeen.seq} (${lastSeen.x},${lastSeen.y})` : "null"}`,
  );
}

async function waitForL1Ownership(
  l1Connection: Connection,
  posPda: PublicKey,
  expectedOwner: PublicKey,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastOwner = "missing";
  while (Date.now() < deadline) {
    const info = await l1Connection.getAccountInfo(posPda, "confirmed");
    if (info) {
      lastOwner = info.owner.toBase58();
      if (info.owner.equals(expectedOwner)) {
        return;
      }
    }
    await sleep(250);
  }
  throw new Error(
    `Timed out after ${timeoutMs} ms waiting for L1 ownership of ${posPda.toBase58()} to return to ${expectedOwner.toBase58()} (last owner: ${lastOwner})`,
  );
}

async function queryRouterDelegationStatus(
  routerUrl: string,
  account: PublicKey,
): Promise<DelegationStatusResponse> {
  const res = await fetch(routerUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getDelegationStatus",
      params: [account.toBase58()],
    }),
  });
  const body = (await res.json()) as {
    result?: DelegationStatusResponse;
    error?: { message: string };
  };
  if (body.error) {
    throw new Error(`Router getDelegationStatus failed: ${body.error.message}`);
  }
  if (!body.result) {
    throw new Error("Router returned empty getDelegationStatus result");
  }
  return body.result;
}

async function estimateUpfrontBudgetLamports(
  config: BenchConfig,
  l1Connection: Connection,
  needsDeploy: boolean,
  clientFundingLamports: number,
): Promise<{
  deployLamports: number;
  clientFundingTotalLamports: number;
  sessionRentTotalLamports: number;
  setupFeeTotalLamports: number;
  safetyBufferLamports: number;
  totalLamports: number;
}> {
  let deployLamports = 0;
  if (needsDeploy) {
    const soBytes = fs.statSync(SO_PATH).size;
    // BPF upgradeable deploy allocates a Program account (36 B) and ProgramData (45 + soBytes),
    // and briefly holds a buffer account (37 + soBytes) during upload.
    const programAccountRent = await l1Connection.getMinimumBalanceForRentExemption(36);
    const programDataRent = await l1Connection.getMinimumBalanceForRentExemption(45 + soBytes);
    const deployWriteTxFees = (Math.ceil(soBytes / 900) + 4) * 5_000;
    deployLamports = programAccountRent + programDataRent + deployWriteTxFees;
  }

  const clientFundingTotalLamports = clientFundingLamports * config.clients;
  const sessionRentPerClient =
    config.sessionMode === "session"
      ? await l1Connection.getMinimumBalanceForRentExemption(200)
      : 0;
  const sessionRentTotalLamports = sessionRentPerClient * config.clients;
  const setupFeeTotalLamports = 25_000 * config.clients;
  const safetyBufferLamports = Math.round((needsDeploy ? 0.01 : 0.005) * LAMPORTS_PER_SOL);
  const totalLamports =
    deployLamports +
    clientFundingTotalLamports +
    sessionRentTotalLamports +
    setupFeeTotalLamports +
    safetyBufferLamports;

  return {
    deployLamports,
    clientFundingTotalLamports,
    sessionRentTotalLamports,
    setupFeeTotalLamports,
    safetyBufferLamports,
    totalLamports,
  };
}

async function deployProgramOnL1(
  config: BenchConfig,
  l1Connection: Connection,
  idl: Idl,
): Promise<void> {
  assertProgramIdConsistency(idl, true);

  console.log(`[setup] Deploying ${SO_PATH} to ${config.l1RpcUrl}...`);
  execFileSync(
    "solana",
    [
      "program",
      "deploy",
      SO_PATH,
      "--program-id",
      PROGRAM_KEYPAIR_PATH,
      "--url",
      config.l1RpcUrl,
      "--keypair",
      config.walletPath,
      "--commitment",
      "confirmed",
    ],
    {
      cwd: SPIKE_ROOT,
      stdio: "inherit",
    },
  );

  // BPF Upgradeable programs become executable one slot after deployment.
  const deploySlot = await l1Connection.getSlot("confirmed");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const currentSlot = await l1Connection.getSlot("confirmed");
    if (currentSlot > deploySlot) break;
    await sleep(250);
  }
}

async function sendAndConfirmL1(
  connection: Connection,
  tx: Transaction,
  feePayer: PublicKey,
  signers: Keypair[],
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.feePayer = feePayer;
  tx.recentBlockhash = blockhash;
  tx.sign(...signers);
  const sig = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    preflightCommitment: "confirmed",
  });
  const confirmation = await connection.confirmTransaction(
    { signature: sig, blockhash, lastValidBlockHeight },
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error(`L1 tx ${sig} failed: ${JSON.stringify(confirmation.value.err)}`);
  }
  return sig;
}

async function waitForErDelegation(
  erConnection: Connection,
  posPda: PublicKey,
  programId: PublicKey,
  timeoutMs = 30_000,
): Promise<DecodedPos> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const info = await erConnection.getAccountInfo(posPda, "confirmed");
      if (info && info.owner.equals(programId) && info.data.length >= 60) {
        return decodePos(info.data);
      }
    } catch {
      // Transient ER clone wait
    }
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for ${posPda.toBase58()} to appear on ER (${erConnection.rpcEndpoint})`,
  );
}

async function cleanupManagedClients(params: {
  config: BenchConfig;
  l1Connection: Connection;
  payer: Keypair;
  idl: Idl;
  programId: PublicKey;
  managedClients: ManagedClient[];
  erConnection: Connection | null;
  erProgram: Program | null;
  resolvedErRpc: string;
  resolvedErWs: string;
}): Promise<CleanupSummary> {
  const { config, l1Connection, payer, idl, programId, managedClients } = params;
  const results: ClientCleanupResult[] = managedClients.map((m) => ({
    client: m.index,
    authority: m.authority.publicKey.toBase58(),
    posPda: m.posPda.toBase58(),
    wasDelegatedOnL1: false,
    undelegateSignature: null,
    undelegatedOnL1: false,
    undelegateError: null,
    preSweepBalanceLamports: 0,
    sweepFeeLamports: 0,
    recoveredLamports: 0,
    unrecoveredLamports: 0,
    sweepSignature: null,
    sweepError: null,
  }));

  if (managedClients.length === 0) {
    return {
      undelegateEnabled: config.undelegate,
      undelegatedClients: 0,
      undelegationFailedClients: 0,
      totalRecoveredLamports: 0,
      totalUnrecoveredLamports: 0,
      clients: results,
    };
  }

  let undelegatedClients = 0;
  let undelegationFailedClients = 0;

  // Step 1: Undelegate any Pos PDA currently owned by the Delegation Program on L1,
  // confirm the ER transaction, and wait until L1 ownership returns to programId.
  if (config.undelegate) {
    const delegatedIndices: number[] = [];
    for (let i = 0; i < managedClients.length; i++) {
      try {
        const info = await l1Connection.getAccountInfo(managedClients[i].posPda, "confirmed");
        if (info?.owner.equals(DELEGATION_PROGRAM_ID)) {
          results[i].wasDelegatedOnL1 = true;
          delegatedIndices.push(i);
        }
      } catch (err) {
        results[i].undelegateError = `Failed to inspect L1 owner before undelegate: ${String(err)}`;
        console.warn(
          `[cleanup] L1 owner check failed for client ${managedClients[i].index}: ${String(err)}`,
        );
      }
    }

    if (delegatedIndices.length > 0) {
      console.log(
        `[cleanup] Undelegating ${delegatedIndices.length} delegated client Pos account(s) back to L1...`,
      );
      const cleanupErConn =
        params.erConnection ??
        new Connection(params.resolvedErRpc, {
          wsEndpoint: params.resolvedErWs,
          commitment: config.commitment,
        });
      const cleanupErProgram =
        params.erProgram ??
        new Program(
          idl,
          new AnchorProvider(cleanupErConn, new Wallet(payer), {
            commitment: config.commitment,
          }),
        );

      let cleanupBh: { blockhash: string; lastValidBlockHeight: number } | null = null;
      try {
        cleanupBh = await cleanupErConn.getLatestBlockhash(config.commitment);
      } catch (err) {
        const msg = `Failed to fetch ER blockhash for undelegation: ${String(err)}`;
        console.warn(`[cleanup] ${msg}`);
        for (const idx of delegatedIndices) {
          results[idx].undelegateError = msg;
          undelegationFailedClients++;
        }
      }

      if (cleanupBh) {
        const confirmedForL1Wait: number[] = [];
        for (const idx of delegatedIndices) {
          const client = managedClients[idx];
          try {
            const signer =
              config.sessionMode === "session" ? client.sessionSigner : client.authority;
            const sessionTokenAccount =
              config.sessionMode === "session" ? client.sessionTokenPda : programId;
            const ix = await cleanupErProgram.methods
              .undelegate()
              .accountsPartial({
                payer: signer.publicKey,
                pos: client.posPda,
                sessionToken: sessionTokenAccount,
                magicContext: MAGIC_CONTEXT_ID,
                magicProgram: MAGIC_PROGRAM_ID,
              })
              .instruction();
            const tx = new Transaction({
              feePayer: signer.publicKey,
              blockhash: cleanupBh.blockhash,
              lastValidBlockHeight: cleanupBh.lastValidBlockHeight,
            }).add(ix);
            tx.sign(signer);
            const sig = await cleanupErConn.sendRawTransaction(tx.serialize(), {
              skipPreflight: true,
            });
            results[idx].undelegateSignature = sig;
            await confirmErSignature(cleanupErConn, sig, config.commitment, 15_000);
            confirmedForL1Wait.push(idx);
          } catch (err) {
            results[idx].undelegateError = String(err);
            undelegationFailedClients++;
            console.warn(
              `[cleanup] Undelegate ER tx failed for client ${client.index}: ${String(err)}`,
            );
          }
        }

        // Wait concurrently for L1 ownership of every confirmed undelegation to return.
        await Promise.all(
          confirmedForL1Wait.map(async (idx) => {
            const client = managedClients[idx];
            try {
              await waitForL1Ownership(l1Connection, client.posPda, programId, 30_000);
              results[idx].undelegatedOnL1 = true;
              undelegatedClients++;
            } catch (err) {
              results[idx].undelegateError = String(err);
              undelegationFailedClients++;
              console.warn(
                `[cleanup] L1 ownership did not return for client ${client.index}: ${String(err)}`,
              );
            }
          }),
        );
      }
    }
  }

  // Step 2: Sweep unused L1 SOL from every registered temporary authority back to payer.
  // Runs strictly after undelegation + L1 ownership wait completes, and uses getFeeForMessage.
  console.log(`[cleanup] Sweeping temporary L1 authority balances back to payer...`);
  for (let i = 0; i < managedClients.length; i++) {
    const client = managedClients[i];
    const res = results[i];
    try {
      const bal = await l1Connection.getBalance(client.authority.publicKey, "confirmed");
      res.preSweepBalanceLamports = bal;
      if (bal === 0) {
        res.unrecoveredLamports = 0;
        continue;
      }

      const { blockhash, lastValidBlockHeight } =
        await l1Connection.getLatestBlockhash("confirmed");
      const probeTx = new Transaction({
        feePayer: client.authority.publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(
        SystemProgram.transfer({
          fromPubkey: client.authority.publicKey,
          toPubkey: payer.publicKey,
          lamports: bal,
        }),
      );
      const feeResp = await l1Connection.getFeeForMessage(probeTx.compileMessage(), "confirmed");
      if (feeResp.value === null) {
        throw new Error("getFeeForMessage returned null for sweep transaction");
      }
      const fee = feeResp.value;
      res.sweepFeeLamports = fee;

      const sweepable = bal - fee;
      if (sweepable > 0) {
        const sweepTx = new Transaction({
          feePayer: client.authority.publicKey,
          blockhash,
          lastValidBlockHeight,
        }).add(
          SystemProgram.transfer({
            fromPubkey: client.authority.publicKey,
            toPubkey: payer.publicKey,
            lamports: sweepable,
          }),
        );
        sweepTx.sign(client.authority);
        const sig = await l1Connection.sendRawTransaction(sweepTx.serialize(), {
          skipPreflight: false,
          preflightCommitment: "confirmed",
        });
        const conf = await l1Connection.confirmTransaction(
          { signature: sig, blockhash, lastValidBlockHeight },
          "confirmed",
        );
        if (conf.value.err) {
          throw new Error(`L1 sweep tx ${sig} failed: ${JSON.stringify(conf.value.err)}`);
        }
        res.sweepSignature = sig;
        res.recoveredLamports = sweepable;
      }

      res.unrecoveredLamports = await l1Connection.getBalance(
        client.authority.publicKey,
        "confirmed",
      );
    } catch (err) {
      res.sweepError = String(err);
      console.error(
        `[cleanup] Sweep FAILED for client ${client.index} (${client.authority.publicKey.toBase58()}): ${res.sweepError}`,
      );
      try {
        res.unrecoveredLamports = await l1Connection.getBalance(
          client.authority.publicKey,
          "confirmed",
        );
      } catch {
        res.unrecoveredLamports = res.preSweepBalanceLamports;
      }
    }
  }

  const totalRecoveredLamports = results.reduce((acc, r) => acc + r.recoveredLamports, 0);
  const totalUnrecoveredLamports = results.reduce((acc, r) => acc + r.unrecoveredLamports, 0);

  for (const r of results) {
    const statusParts = [
      r.wasDelegatedOnL1
        ? r.undelegatedOnL1
          ? "undelegated=ok"
          : `undelegated=FAILED(${r.undelegateError ?? "unknown"})`
        : "undelegated=n/a",
      `recovered=${r.recoveredLamports} lamports`,
      `fee=${r.sweepFeeLamports}`,
      `unrecovered=${r.unrecoveredLamports} lamports`,
    ];
    if (r.sweepError) {
      statusParts.push(`sweepError=${r.sweepError}`);
    }
    console.log(`[cleanup] Client ${r.client}: ${statusParts.join(", ")}`);
  }
  if (totalUnrecoveredLamports > 0) {
    console.warn(
      `[cleanup] WARNING: ${totalUnrecoveredLamports} unrecovered lamports remain across temporary client authorities!`,
    );
  }

  return {
    undelegateEnabled: config.undelegate,
    undelegatedClients,
    undelegationFailedClients,
    totalRecoveredLamports,
    totalUnrecoveredLamports,
    clients: results,
  };
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const payer = loadKeypair(config.walletPath);

  // Build missing artifacts BEFORE loading IDL so one-command runs work on a fresh clone.
  ensureBuildArtifacts(config);
  const idl = loadIdl();
  assertProgramIdConsistency(idl, false);
  const programId = new PublicKey(idl.address);

  console.log("=== Spike S-SP1: ER Movement Latency & Slot Time ===");
  console.log(`Environment : ${config.env.toUpperCase()}`);
  console.log(`Program ID  : ${programId.toBase58()}`);
  console.log(`Wallet      : ${payer.publicKey.toBase58()}`);
  console.log(`L1 RPC      : ${config.l1RpcUrl}`);
  console.log(`ER RPC      : ${config.erRpcUrl}`);
  console.log(`ER WS       : ${config.erWsUrl}`);
  console.log(`Validator   : ${config.erValidator?.toBase58() ?? "(router default)"}`);
  console.log(
    `Workload    : ${config.clients} clients x ${config.rateHz} Hz for ${config.durationSec}s (${config.sessionMode} mode, ${config.commitment})`,
  );

  const l1Connection = new Connection(config.l1RpcUrl, {
    wsEndpoint: config.l1WsUrl,
    commitment: "confirmed",
  });

  // Check whether program deployment is needed and verify IDs BEFORE spending any SOL.
  const existingProgram = await l1Connection.getAccountInfo(programId, "confirmed");
  const needsDeploy = !existingProgram?.executable;
  if (needsDeploy) {
    if (!config.deploy) {
      throw new Error(
        `Program ${programId.toBase58()} is not deployed on ${config.l1RpcUrl}. Re-run with --deploy.`,
      );
    }
    assertProgramIdConsistency(idl, true);
  } else {
    console.log(`[setup] Program ${programId.toBase58()} already deployed on L1.`);
  }

  const clientFundingLamports =
    config.env === "local"
      ? Math.round(0.2 * LAMPORTS_PER_SOL)
      : Math.round(0.025 * LAMPORTS_PER_SOL);

  const budget = await estimateUpfrontBudgetLamports(
    config,
    l1Connection,
    needsDeploy,
    clientFundingLamports,
  );
  console.log(
    `[setup] Upfront L1 budget estimate: total=${(budget.totalLamports / LAMPORTS_PER_SOL).toFixed(4)} SOL ` +
      `(deploy=${(budget.deployLamports / LAMPORTS_PER_SOL).toFixed(4)}, ` +
      `clients=${config.clients}x${(clientFundingLamports / LAMPORTS_PER_SOL).toFixed(4)}=${(budget.clientFundingTotalLamports / LAMPORTS_PER_SOL).toFixed(4)}, ` +
      `sessionRent+fees+buffer=${((budget.sessionRentTotalLamports + budget.setupFeeTotalLamports + budget.safetyBufferLamports) / LAMPORTS_PER_SOL).toFixed(4)})`,
  );

  // Check wallet balance against the FULL upfront budget before spending anything.
  let balance = await l1Connection.getBalance(payer.publicKey, "confirmed");
  console.log(`[setup] L1 wallet balance: ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  if (config.env === "local" && balance < budget.totalLamports) {
    const airdropLamports = Math.max(
      10 * LAMPORTS_PER_SOL,
      budget.totalLamports - balance + 2 * LAMPORTS_PER_SOL,
    );
    console.log(
      `[setup] Requesting localnet airdrop of ${(airdropLamports / LAMPORTS_PER_SOL).toFixed(2)} SOL...`,
    );
    const sig = await l1Connection.requestAirdrop(payer.publicKey, airdropLamports);
    const bh = await l1Connection.getLatestBlockhash("confirmed");
    await l1Connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
    balance = await l1Connection.getBalance(payer.publicKey, "confirmed");
    console.log(`[setup] Localnet wallet balance: ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  }
  if (balance < budget.totalLamports) {
    throw new Error(
      `Insufficient ${config.env} SOL for ${payer.publicKey.toBase58()}: ` +
        `have ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL, need at least ${(budget.totalLamports / LAMPORTS_PER_SOL).toFixed(4)} SOL upfront ` +
        `(deploy=${(budget.deployLamports / LAMPORTS_PER_SOL).toFixed(4)}, ` +
        `clientFunding=${(budget.clientFundingTotalLamports / LAMPORTS_PER_SOL).toFixed(4)}, ` +
        `sessionRent+fees+buffer=${((budget.sessionRentTotalLamports + budget.setupFeeTotalLamports + budget.safetyBufferLamports) / LAMPORTS_PER_SOL).toFixed(4)}).`,
    );
  }

  if (needsDeploy) {
    await deployProgramOnL1(config, l1Connection, idl);
  }

  const l1Provider = new AnchorProvider(l1Connection, new Wallet(payer), {
    commitment: "confirmed",
  });
  const l1Program = new Program(idl, l1Provider);
  const sessionTokenManager = new SessionTokenManager(l1Provider.wallet, l1Connection);

  // Track every temporary client authority BEFORE funding so finally can always sweep balances.
  const managedClients: ManagedClient[] = [];
  let resolvedErRpc = config.erRpcUrl;
  let resolvedErWs = config.erWsUrl;
  let erConnection: Connection | null = null;
  let erProgram: Program | null = null;
  let clients: ClientRuntime[] = [];
  let slotSubId: number | null = null;
  let bhTimer: ReturnType<typeof setInterval> | null = null;
  let slotSampleTimer: ReturnType<typeof setInterval> | null = null;
  let cleanupSummary: CleanupSummary | null = null;

  const teardownConnectionsAndTimers = async (): Promise<void> => {
    if (bhTimer !== null) {
      clearInterval(bhTimer);
      bhTimer = null;
    }
    if (slotSampleTimer !== null) {
      clearInterval(slotSampleTimer);
      slotSampleTimer = null;
    }
    if (slotSubId !== null && erConnection !== null) {
      const idToRemove = slotSubId;
      slotSubId = null;
      try {
        await erConnection.removeSlotChangeListener(idToRemove);
      } catch {
        // Ignore teardown error
      }
    }
    for (const client of clients) {
      while (client.subIds.length > 0) {
        const subId = client.subIds.pop();
        if (subId === undefined) continue;
        try {
          await client.wsConn.removeAccountChangeListener(subId);
        } catch {
          // Ignore teardown error
        }
      }
    }
  };

  try {
    console.log(`[setup] Initializing & delegating ${config.clients} clients on L1...`);
    for (let i = 0; i < config.clients; i++) {
      const authority = Keypair.generate();
      const sessionSigner = Keypair.generate();
      const [posPda] = PublicKey.findProgramAddressSync(
        [POS_SEED, authority.publicKey.toBuffer()],
        programId,
      );
      const [sessionTokenPda] = PublicKey.findProgramAddressSync(
        [
          SESSION_TOKEN_SEED,
          programId.toBuffer(),
          sessionSigner.publicKey.toBuffer(),
          authority.publicKey.toBuffer(),
        ],
        sessionTokenManager.program.programId,
      );

      // Register in cleanup list BEFORE funding so any subsequent failure sweeps funds back.
      const managed: ManagedClient = {
        index: i,
        authority,
        sessionSigner,
        posPda,
        sessionTokenPda,
        fundingAttempted: false,
        delegated: false,
      };
      managedClients.push(managed);

      // 1. Fund authority + initialize Pos
      const fundIx = SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: authority.publicKey,
        lamports: clientFundingLamports,
      });
      const initIx = await l1Program.methods
        .initialize()
        .accounts({
          user: authority.publicKey,
        })
        .instruction();

      const setupTx = new Transaction().add(fundIx, initIx);

      // 2. Create SessionTokenV2 on L1 if in session mode
      const signers: Keypair[] = [payer, authority];
      if (config.sessionMode === "session") {
        const validUntil = new BN(Math.floor(Date.now() / 1000) + 3600);
        const createSessionIx = await sessionTokenManager.program.methods
          .createSessionV2(false, validUntil, null)
          .accounts({
            targetProgram: programId,
            sessionSigner: sessionSigner.publicKey,
            feePayer: payer.publicKey,
            authority: authority.publicKey,
          })
          .instruction();
        setupTx.add(createSessionIx);
        signers.push(sessionSigner);
      }

      managed.fundingAttempted = true;
      await sendAndConfirmL1(l1Connection, setupTx, payer.publicKey, signers);

      // 3. Delegate Pos PDA to ER
      const delegateBuilder = l1Program.methods.delegate().accounts({
        payer: authority.publicKey,
        pda: posPda,
      });
      if (config.erValidator) {
        delegateBuilder.remainingAccounts([
          {
            pubkey: config.erValidator,
            isSigner: false,
            isWritable: false,
          },
        ]);
      }
      const delegateIx = await delegateBuilder.instruction();
      await sendAndConfirmL1(l1Connection, new Transaction().add(delegateIx), authority.publicKey, [
        authority,
      ]);

      const baseInfo = await l1Connection.getAccountInfo(posPda, "confirmed");
      if (!baseInfo?.owner.equals(DELEGATION_PROGRAM_ID)) {
        throw new Error(
          `Client ${i} Pos PDA ${posPda.toBase58()} is not owned by Delegation Program after delegate tx.`,
        );
      }
      managed.delegated = true;

      console.log(
        `[setup] Client ${i}: authority=${authority.publicKey.toBase58().slice(0, 8)}... pos=${posPda.toBase58().slice(0, 8)}... session=${sessionTokenPda.toBase58().slice(0, 8)}... delegated`,
      );
    }

    // Resolve ER endpoint via Magic Router on devnet if user did not pin --er-rpc.
    if (
      config.env === "devnet" &&
      config.routerRpcUrl &&
      !process.argv.some((a) => a.startsWith("--er-rpc")) &&
      !process.env.ER_RPC_URL
    ) {
      try {
        const status = await queryRouterDelegationStatus(
          config.routerRpcUrl,
          managedClients[0].posPda,
        );
        if (status.isDelegated && status.fqdn) {
          resolvedErRpc = status.fqdn.replace(/\/$/, "");
          resolvedErWs = deriveWsUrl(resolvedErRpc, false);
          console.log(
            `[setup] Router resolved ER endpoint: ${resolvedErRpc} (WS: ${resolvedErWs})`,
          );
        }
      } catch (err) {
        console.warn(`[setup] Router discovery failed (${String(err)}); using ${resolvedErRpc}`);
      }
    }

    erConnection = new Connection(resolvedErRpc, {
      wsEndpoint: resolvedErWs,
      commitment: config.commitment,
    });
    const erVersion = await erConnection.getVersion();
    console.log(`[setup] ER version: ${JSON.stringify(erVersion)}`);

    // Wait until all delegated Pos PDAs are live on ER.
    const initialPositions: DecodedPos[] = [];
    for (const c of managedClients) {
      const pos = await waitForErDelegation(erConnection, c.posPda, programId);
      initialPositions.push(pos);
    }
    console.log(`[setup] All ${config.clients} Pos accounts live on ER.`);

    erProgram = new Program(
      idl,
      new AnchorProvider(erConnection, new Wallet(payer), {
        commitment: config.commitment,
      }),
    );

    // Build runtime state and open one ER WebSocket connection per client.
    clients = managedClients.map((c, idx) => ({
      index: c.index,
      authority: c.authority,
      sessionSigner: c.sessionSigner,
      posPda: c.posPda,
      sessionTokenPda: c.sessionTokenPda,
      wsConn: new Connection(resolvedErRpc, {
        wsEndpoint: resolvedErWs,
        commitment: config.commitment,
      }),
      subIds: [],
      initialSeq: initialPositions[idx].seq,
      finalSeq: initialPositions[idx].seq,
      sentCount: 0,
      sendErrors: 0,
      sendErrorSamples: [],
      pendingByCoord: new Map(),
      pendingOrder: [],
      highestSelfTick: -1,
      highestPeerTickFrom: new Map(),
      firstObservedSlot: null,
      firstObservedAtMs: null,
      lastObservedSlot: null,
      lastObservedAtMs: null,
    }));

    // Latency collectors (populated only while benchActive === true).
    const selfEchoLatenciesMs: number[] = [];
    const peerEchoLatenciesMs: number[] = [];
    const perClientSelfLatenciesMs: number[][] = clients.map(() => []);
    const perClientPeerLatenciesMs: number[][] = clients.map(() => []);

    // Warmup subscription-readiness tracking (used before benchActive flips true).
    const warmupExpectedCoord = new Map<number, { x: number; y: number }>();
    const warmupObservedBy = new Map<number, Set<number>>();
    let benchActive = false;

    // Subscribe each client to EVERY client's Pos PDA via ER WebSocket BEFORE warmup so
    // warmup moves verify both session auth AND live WS delivery across all N x N listeners.
    for (const observer of clients) {
      for (const target of clients) {
        const subId = observer.wsConn.onAccountChange(
          target.posPda,
          (accountInfo: AccountInfo<Buffer>) => {
            const recvMs = performance.now();
            if (accountInfo.data.length < 60) return;
            const pos = decodePos(accountInfo.data);

            if (!benchActive) {
              const expected = warmupExpectedCoord.get(target.index);
              if (expected && pos.x === expected.x && pos.y === expected.y) {
                const seen = warmupObservedBy.get(target.index);
                if (seen) seen.add(observer.index);
              }
              return;
            }

            if (observer.index === target.index) {
              if (target.firstObservedSlot === null && pos.seq > target.initialSeq) {
                target.firstObservedSlot = pos.lastSlot;
                target.firstObservedAtMs = recvMs;
              }
              if (pos.seq > target.initialSeq) {
                target.lastObservedSlot = pos.lastSlot;
                target.lastObservedAtMs = recvMs;
              }
            }

            const key = `${pos.x},${pos.y}`;
            const matched = target.pendingByCoord.get(key);
            if (!matched) return;

            const latency = recvMs - matched.sentAtMs;
            if (observer.index === target.index) {
              if (!matched.selfObserved) {
                matched.selfObserved = true;
                matched.selfEchoLatencyMs = latency;
                matched.selfArrivedLate = matched.tick < target.highestSelfTick;
                selfEchoLatenciesMs.push(latency);
                perClientSelfLatenciesMs[target.index].push(latency);
              }
              if (matched.tick > target.highestSelfTick) {
                target.highestSelfTick = matched.tick;
              }
            } else {
              const prevHigh = observer.highestPeerTickFrom.get(target.index) ?? -1;
              if (!matched.peerObservedBy.has(observer.index)) {
                matched.peerObservedBy.set(observer.index, {
                  latencyMs: latency,
                  late: matched.tick < prevHigh,
                });
                peerEchoLatenciesMs.push(latency);
                perClientPeerLatenciesMs[observer.index].push(latency);
              }
              if (matched.tick > prevHigh) {
                observer.highestPeerTickFrom.set(target.index, matched.tick);
              }
            }
          },
          config.commitment,
        );
        observer.subIds.push(subId);
      }
    }

    // Subscribe to ER slot changes (best effort; some proxies may not forward slotSubscribe).
    let wsSlotUpdates = 0;
    let wsFirstSlot: number | null = null;
    let wsLastSlot: number | null = null;
    slotSubId = erConnection.onSlotChange((slotInfo) => {
      if (!benchActive) return;
      wsSlotUpdates++;
      if (wsFirstSlot === null) wsFirstSlot = slotInfo.slot;
      wsLastSlot = slotInfo.slot;
    });

    // Give WS connections a short initial handshake window before probing.
    await sleep(300);

    // Warmup + WS subscription readiness verification:
    // Send a move per client, confirm at config.commitment, wait for Pos.seq at config.commitment,
    // and verify EVERY observer receives the exact accountChange notification over WS.
    console.log(
      `[warmup] Verifying session auth at "${config.commitment}" and ${clients.length * clients.length} WS subscriptions...`,
    );
    for (const c of clients) {
      const signer = config.sessionMode === "session" ? c.sessionSigner : c.authority;
      const sessionTokenAccount = config.sessionMode === "session" ? c.sessionTokenPda : programId;
      let wsReady = false;

      for (let attempt = 0; attempt < 5; attempt++) {
        const preInfo = await erConnection.getAccountInfo(c.posPda, config.commitment);
        if (!preInfo || preInfo.data.length < 60) {
          throw new Error(`Pos account unavailable before warmup for client ${c.index}`);
        }
        const preSeq = decodePos(preInfo.data).seq;
        // Warmup coords stay strictly below ARENA_MIN_X (100) so they never collide with ticks.
        const wx = 50 + attempt;
        const wy = 50 + c.index;
        warmupExpectedCoord.set(c.index, { x: wx, y: wy });
        warmupObservedBy.set(c.index, new Set());

        const warmupBh = await erConnection.getLatestBlockhash(config.commitment);
        const ix = await erProgram.methods
          .movePos(wx, wy)
          .accountsPartial({
            payer: signer.publicKey,
            pos: c.posPda,
            sessionToken: sessionTokenAccount,
          })
          .instruction();
        const tx = new Transaction({
          feePayer: signer.publicKey,
          blockhash: warmupBh.blockhash,
          lastValidBlockHeight: warmupBh.lastValidBlockHeight,
        }).add(ix);
        tx.sign(signer);

        const sig = await erConnection.sendRawTransaction(tx.serialize(), {
          skipPreflight: false,
          preflightCommitment: config.commitment,
        });
        await confirmErSignature(erConnection, sig, config.commitment, 15_000);

        const postPos = await waitForPosAtCommitment(
          erConnection,
          c.posPda,
          config.commitment,
          preSeq + 1n,
          wx,
          wy,
          10_000,
        );
        c.initialSeq = postPos.seq;

        // Wait up to 2.5s for all N observers to receive this warmup update over WS.
        const wsDeadline = Date.now() + 2_500;
        while (Date.now() < wsDeadline) {
          if ((warmupObservedBy.get(c.index)?.size ?? 0) === clients.length) {
            wsReady = true;
            break;
          }
          await sleep(25);
        }
        if (wsReady) break;

        console.log(
          `[warmup] Client ${c.index} attempt ${attempt + 1}: WS ready for ${warmupObservedBy.get(c.index)?.size ?? 0}/${clients.length} observers; retrying probe...`,
        );
      }

      if (!wsReady) {
        const seen = warmupObservedBy.get(c.index) ?? new Set<number>();
        const missing = clients
          .map((obs) => obs.index)
          .filter((observerIdx) => !seen.has(observerIdx));
        throw new Error(
          `WS subscription readiness timed out for target client ${c.index}; missing observers: [${missing.join(", ")}]`,
        );
      }
    }
    warmupExpectedCoord.clear();
    warmupObservedBy.clear();
    benchActive = true;
    console.log(
      `[warmup] Session auth at "${config.commitment}" and all ${clients.length * clients.length} WS subscriptions verified.`,
    );

    // Pre-build reusable blockhash refresher (every 2s).
    let latestBlockhash = await erConnection.getLatestBlockhash(config.commitment);
    const activeErConnection = erConnection;
    const activeErProgram = erProgram;
    bhTimer = setInterval(() => {
      activeErConnection
        .getLatestBlockhash(config.commitment)
        .then((bh) => {
          latestBlockhash = bh;
        })
        .catch(() => {
          // Keep previous valid blockhash
        });
    }, 2_000);

    // Periodic ER slot sampler (every 1s), consistently timestamped at RPC midpoint.
    const slotSamples: SlotSample[] = [];
    let slotSamplingActive = true;
    const startSlotSample = await sampleSlot(activeErConnection, config.commitment);
    slotSamples.push(startSlotSample);

    slotSampleTimer = setInterval(() => {
      if (!slotSamplingActive) return;
      sampleSlot(activeErConnection, config.commitment)
        .then((sample) => {
          if (slotSamplingActive) {
            slotSamples.push(sample);
          }
        })
        .catch(() => {
          // Ignore transient poll error
        });
    }, 1_000);

    const totalTicks = Math.round(config.durationSec * config.rateHz);
    const intervalMs = 1000 / config.rateHz;

    async function buildMoveIx(
      client: ClientRuntime,
      x: number,
      y: number,
    ): Promise<TransactionInstruction> {
      const signer = config.sessionMode === "session" ? client.sessionSigner : client.authority;
      const sessionTokenAccount =
        config.sessionMode === "session" ? client.sessionTokenPda : programId;
      return activeErProgram.methods
        .movePos(x, y)
        .accountsPartial({
          payer: signer.publicKey,
          pos: client.posPda,
          sessionToken: sessionTokenAccount,
        })
        .instruction();
    }

    console.log(
      `[bench] Running ${totalTicks} ticks/client (${totalTicks * config.clients} total moves) at ${config.rateHz} Hz...`,
    );

    const sendPromises: Array<Promise<void>> = [];
    const benchStartMs = performance.now();
    await Promise.all(
      clients.map(async (client) => {
        const staggerMs = Math.floor((client.index * intervalMs) / clients.length);
        if (staggerMs > 0) await sleep(staggerMs);

        const signer = config.sessionMode === "session" ? client.sessionSigner : client.authority;

        for (let tick = 0; tick < totalTicks; tick++) {
          const targetTime = benchStartMs + staggerMs + tick * intervalMs;
          const waitMs = targetTime - performance.now();
          if (waitMs > 1) {
            await sleep(waitMs);
          }

          const { x, y } = coordForTick(client.index, tick);
          const ix = await buildMoveIx(client, x, y);
          const bh = latestBlockhash;
          const tx = new Transaction({
            feePayer: signer.publicKey,
            blockhash: bh.blockhash,
            lastValidBlockHeight: bh.lastValidBlockHeight,
          }).add(ix);
          tx.sign(signer);
          const rawTx = tx.serialize();

          const pending: PendingMove = {
            tick,
            x,
            y,
            sentAtMs: performance.now(),
            signature: null,
            sendError: null,
            txConfirmed: false,
            txOnchainErr: null,
            selfObserved: false,
            selfEchoLatencyMs: null,
            selfArrivedLate: false,
            peerObservedBy: new Map(),
          };
          client.pendingByCoord.set(`${x},${y}`, pending);
          client.pendingOrder.push(pending);
          client.sentCount++;

          // Fire-and-forget matching Snatchers netcode (ARCHITECTURE §8: skipPreflight).
          const sendPromise = activeErConnection
            .sendRawTransaction(rawTx, {
              skipPreflight: true,
              maxRetries: 0,
            })
            .then((sig) => {
              pending.signature = sig;
            })
            .catch((err: unknown) => {
              const msg = String(err);
              pending.sendError = msg;
              client.sendErrors++;
              if (client.sendErrorSamples.length < 5) {
                client.sendErrorSamples.push(msg);
              }
            });
          sendPromises.push(sendPromise);
        }
      }),
    );

    // Ensure all RPC send responses have settled and drain tail echoes for 3 seconds.
    console.log("[bench] Waiting 3s for trailing WS echoes...");
    await Promise.all([Promise.allSettled(sendPromises), sleep(3_000)]);

    slotSamplingActive = false;
    benchActive = false;
    if (bhTimer !== null) {
      clearInterval(bhTimer);
      bhTimer = null;
    }
    if (slotSampleTimer !== null) {
      clearInterval(slotSampleTimer);
      slotSampleTimer = null;
    }

    const endSlotSample = await sampleSlot(activeErConnection, config.commitment);
    slotSamples.push(endSlotSample);
    slotSamples.sort((a, b) => a.tMs - b.tMs);

    // Read final Pos account seq on ER to measure exact onchain applied count.
    for (const client of clients) {
      const info = await activeErConnection.getAccountInfo(client.posPda, config.commitment);
      if (info && info.data.length >= 60) {
        client.finalSeq = decodePos(info.data).seq;
      }
    }

    // Batch-check signature statuses in chunks of 200 and map outcomes onto each PendingMove.
    let checkedSignatures = 0;
    let confirmedSignatures = 0;
    let onchainTxErrors = 0;
    const txErrorSamples: string[] = [];

    for (const client of clients) {
      const signedMoves = client.pendingOrder.filter((m) => m.signature !== null);
      for (let offset = 0; offset < signedMoves.length; offset += 200) {
        const chunkMoves = signedMoves.slice(offset, offset + 200);
        const chunkSigs = chunkMoves.map((m) => m.signature as string);
        try {
          const res = await activeErConnection.getSignatureStatuses(chunkSigs, {
            searchTransactionHistory: true,
          });
          for (let j = 0; j < chunkMoves.length; j++) {
            const st = res.value[j];
            const move = chunkMoves[j];
            checkedSignatures++;
            if (st?.err) {
              const errStr = JSON.stringify(st.err);
              move.txOnchainErr = errStr;
              onchainTxErrors++;
              if (txErrorSamples.length < 5) {
                txErrorSamples.push(errStr);
              }
            } else if (meetsCommitment(st?.confirmationStatus, config.commitment)) {
              move.txConfirmed = true;
              confirmedSignatures++;
            } else if (st?.confirmationStatus) {
              // Confirmed below target commitment, still landed without error.
              move.txConfirmed = true;
              confirmedSignatures++;
            }
          }
        } catch {
          // Some ER builds limit history depth; finalSeq remains ground truth.
        }
      }
    }

    // Tear down WS subscriptions before cleanup & reporting.
    await teardownConnectionsAndTimers();

    // Reconcile every sent move against its tx outcome and classify self + peer delivery
    // into mutually exclusive buckets: onTimeExact, late, coalesced, failed, missingConfirmed.
    const totalSent = clients.reduce((acc, c) => acc + c.sentCount, 0);
    const totalSendErrors = clients.reduce((acc, c) => acc + c.sendErrors, 0);
    const totalApplied = clients.reduce((acc, c) => acc + Number(c.finalSeq - c.initialSeq), 0);
    const totalFailedOrDropped = Math.max(0, totalSent - totalApplied);
    const failureRatePct =
      totalSent > 0 ? Number(((totalFailedOrDropped / totalSent) * 100).toFixed(3)) : 0;

    let wsSelfOnTimeExact = 0;
    let wsSelfLate = 0;
    let wsSelfCoalesced = 0;
    let wsSelfFailed = 0;
    let wsSelfMissingConfirmed = 0;

    let wsPeerExpected = 0;
    let wsPeerOnTimeExact = 0;
    let wsPeerLate = 0;
    let wsPeerCoalesced = 0;
    let wsPeerFailed = 0;
    let wsPeerMissingConfirmed = 0;

    for (const target of clients) {
      const targetApplied = Number(target.finalSeq - target.initialSeq);
      const allAppliedOnchain = targetApplied === target.sentCount;

      for (const move of target.pendingOrder) {
        const failedSend = move.sendError !== null || move.signature === null;
        const failedOnchain = move.txOnchainErr !== null;
        const succeededOnchain =
          !failedSend &&
          !failedOnchain &&
          (move.txConfirmed ||
            move.selfObserved ||
            move.peerObservedBy.size > 0 ||
            allAppliedOnchain);

        // Self delivery classification
        if (move.selfObserved) {
          if (move.selfArrivedLate) {
            wsSelfLate++;
          } else {
            wsSelfOnTimeExact++;
          }
        } else if (!succeededOnchain) {
          wsSelfFailed++;
        } else if (move.tick < target.highestSelfTick) {
          wsSelfCoalesced++;
        } else {
          wsSelfMissingConfirmed++;
        }

        // Peer delivery classification
        for (const observer of clients) {
          if (observer.index === target.index) continue;
          wsPeerExpected++;
          const obs = move.peerObservedBy.get(observer.index);
          const obsHigh = observer.highestPeerTickFrom.get(target.index) ?? -1;
          if (obs) {
            if (obs.late) {
              wsPeerLate++;
            } else {
              wsPeerOnTimeExact++;
            }
          } else if (!succeededOnchain) {
            wsPeerFailed++;
          } else if (move.tick < obsHigh) {
            wsPeerCoalesced++;
          } else {
            wsPeerMissingConfirmed++;
          }
        }
      }
    }

    const totalSelfEchoed = wsSelfOnTimeExact + wsSelfLate;
    const totalPeerEchoed = wsPeerOnTimeExact + wsPeerLate;

    // Slot rate calculations (using consistent RPC midpoint timestamps).
    const elapsedSec = (endSlotSample.tMs - startSlotSample.tMs) / 1000;
    const slotsElapsed = endSlotSample.slot - startSlotSample.slot;
    const slotsPerSec = elapsedSec > 0 ? slotsElapsed / elapsedSec : 0;
    const msPerSlot = slotsPerSec > 0 ? 1000 / slotsPerSec : 0;

    const intervalRates: number[] = [];
    for (let i = 1; i < slotSamples.length; i++) {
      const dt = (slotSamples[i].tMs - slotSamples[i - 1].tMs) / 1000;
      const ds = slotSamples[i].slot - slotSamples[i - 1].slot;
      if (dt >= 0.5 && ds >= 0) {
        intervalRates.push(ds / dt);
      }
    }
    const slotSampleRttStats = computePercentiles(slotSamples.map((s) => s.rttMs));

    // Onchain Clock::get()?.slot progression rate across clients.
    const clockRates: number[] = [];
    for (const c of clients) {
      if (
        c.firstObservedSlot !== null &&
        c.lastObservedSlot !== null &&
        c.firstObservedAtMs !== null &&
        c.lastObservedAtMs !== null &&
        c.lastObservedAtMs > c.firstObservedAtMs
      ) {
        const dtSec = (c.lastObservedAtMs - c.firstObservedAtMs) / 1000;
        const ds = Number(c.lastObservedSlot - c.firstObservedSlot);
        if (dtSec > 1 && ds > 0) {
          clockRates.push(ds / dtSec);
        }
      }
    }

    // Run cleanup before writing JSON report so cleanup results are captured in the report.
    cleanupSummary = await cleanupManagedClients({
      config,
      l1Connection,
      payer,
      idl,
      programId,
      managedClients,
      erConnection,
      erProgram,
      resolvedErRpc,
      resolvedErWs,
    });

    const selfEchoStats = computePercentiles(selfEchoLatenciesMs);
    const peerEchoStats = computePercentiles(peerEchoLatenciesMs);
    const intervalRateStats = computePercentiles(intervalRates);

    const report = {
      meta: {
        environment: config.env,
        timestamp: new Date().toISOString(),
        programId: programId.toBase58(),
        l1RpcUrl: config.l1RpcUrl,
        erRpcUrl: resolvedErRpc,
        erWsUrl: resolvedErWs,
        routerRpcUrl: config.routerRpcUrl,
        erValidator: config.erValidator?.toBase58() ?? null,
        erVersion,
        clients: config.clients,
        rateHz: config.rateHz,
        durationSec: config.durationSec,
        sessionMode: config.sessionMode,
        commitment: config.commitment,
      },
      moves: {
        totalSent,
        totalAppliedOnchain: totalApplied,
        totalSendErrors,
        totalFailedOrDropped,
        failureRatePct,
        wsSelfOnTimeExact,
        wsSelfLate,
        wsSelfEchoedExact: totalSelfEchoed,
        wsSelfCoalesced,
        wsSelfFailed,
        wsSelfMissingConfirmed,
        wsSelfAccountedPct:
          totalSent > 0
            ? Number((((totalSelfEchoed + wsSelfCoalesced) / totalSent) * 100).toFixed(2))
            : 0,
        wsPeer: {
          expected: wsPeerExpected,
          onTimeExact: wsPeerOnTimeExact,
          late: wsPeerLate,
          echoedExact: totalPeerEchoed,
          coalesced: wsPeerCoalesced,
          failed: wsPeerFailed,
          missingConfirmed: wsPeerMissingConfirmed,
        },
        signatureChecks: {
          checked: checkedSignatures,
          confirmed: confirmedSignatures,
          onchainErrors: onchainTxErrors,
          errorSamples: txErrorSamples,
        },
        sendErrorSamples: clients.flatMap((c) => c.sendErrorSamples).slice(0, 5),
      },
      latencyMs: {
        selfSendToWsEcho: selfEchoStats,
        peerSendToWsEcho: peerEchoStats,
        perClientSelf: perClientSelfLatenciesMs.map((samples, idx) => ({
          client: idx,
          sent: clients[idx].sentCount,
          applied: Number(clients[idx].finalSeq - clients[idx].initialSeq),
          ...computePercentiles(samples),
        })),
        perObserverPeer: perClientPeerLatenciesMs.map((samples, idx) => ({
          observerClient: idx,
          ...computePercentiles(samples),
        })),
      },
      erSlotTime: {
        startSlot: startSlotSample.slot,
        endSlot: endSlotSample.slot,
        slotsElapsed,
        elapsedSec: Number(elapsedSec.toFixed(3)),
        slotsPerSec: Number(slotsPerSec.toFixed(2)),
        msPerSlot: Number(msPerSlot.toFixed(2)),
        perSecondSlotsPerSec: intervalRateStats,
        slotSampleRttMs: slotSampleRttStats,
        onchainClockSlotsPerSecMean:
          clockRates.length > 0
            ? Number((clockRates.reduce((a, b) => a + b, 0) / clockRates.length).toFixed(2))
            : null,
        wsSlotSubscribe: {
          notifications: wsSlotUpdates,
          firstSlot: wsFirstSlot,
          lastSlot: wsLastSlot,
        },
      },
      cleanup: cleanupSummary,
    };

    fs.mkdirSync(path.dirname(config.outPath), { recursive: true });
    fs.writeFileSync(config.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log("\n=== S-SP1 Benchmark Summary ===");
    console.log(`Env               : ${report.meta.environment.toUpperCase()}`);
    console.log(
      `Moves             : sent=${totalSent}, applied=${totalApplied}, sendErrors=${totalSendErrors}, failureRate=${failureRatePct}%`,
    );
    console.log(
      `WS self delivery  : exact=${totalSelfEchoed} (onTime=${wsSelfOnTimeExact}, late=${wsSelfLate}), coalesced=${wsSelfCoalesced}, failed=${wsSelfFailed}, missingConfirmed=${wsSelfMissingConfirmed} (${report.moves.wsSelfAccountedPct}% delivered/coalesced)`,
    );
    console.log(
      `WS peer delivery  : exact=${totalPeerEchoed} (onTime=${wsPeerOnTimeExact}, late=${wsPeerLate}), coalesced=${wsPeerCoalesced}, failed=${wsPeerFailed}, missingConfirmed=${wsPeerMissingConfirmed} / ${wsPeerExpected}`,
    );
    console.log(
      `Self send->echo   : p50=${selfEchoStats.p50} ms | p95=${selfEchoStats.p95} ms | p99=${selfEchoStats.p99} ms (min=${selfEchoStats.min}, max=${selfEchoStats.max}, n=${selfEchoStats.count})`,
    );
    console.log(
      `Peer send->echo   : p50=${peerEchoStats.p50} ms | p95=${peerEchoStats.p95} ms | p99=${peerEchoStats.p99} ms (min=${peerEchoStats.min}, max=${peerEchoStats.max}, n=${peerEchoStats.count})`,
    );
    console.log(
      `ER slot time      : ${report.erSlotTime.slotsPerSec} slots/s (${report.erSlotTime.msPerSlot} ms/slot; ${slotsElapsed} slots in ${report.erSlotTime.elapsedSec}s; Clock mean=${report.erSlotTime.onchainClockSlotsPerSecMean ?? "n/a"} slots/s; getSlot RTT p50=${slotSampleRttStats.p50} ms / p95=${slotSampleRttStats.p95} ms / max=${slotSampleRttStats.max} ms)`,
    );
    console.log(
      `Cleanup           : undelegated=${cleanupSummary.undelegatedClients}/${managedClients.length}, recovered=${(cleanupSummary.totalRecoveredLamports / LAMPORTS_PER_SOL).toFixed(6)} SOL, unrecovered=${cleanupSummary.totalUnrecoveredLamports} lamports`,
    );
    console.log(`JSON written to   : ${config.outPath}`);
  } finally {
    await teardownConnectionsAndTimers();
    if (cleanupSummary === null && managedClients.length > 0) {
      console.log("[cleanup] Running failure-path cleanup for registered temporary authorities...");
      try {
        await cleanupManagedClients({
          config,
          l1Connection,
          payer,
          idl,
          programId,
          managedClients,
          erConnection,
          erProgram,
          resolvedErRpc,
          resolvedErWs,
        });
      } catch (cleanupErr) {
        console.error("[cleanup] Failure-path cleanup encountered an error:", cleanupErr);
      }
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[bench] Fatal error:", err);
    process.exit(1);
  });
