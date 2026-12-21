import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnchorProvider, BN, type Idl, Program, Wallet } from "@coral-xyz/anchor";
import {
  DELEGATION_PROGRAM_ID,
  EPHEMERAL_VAULT_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import {
  type AccountInfo,
  type Commitment,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_ROOT = path.resolve(__dirname, "..");

const IDL_PATH = path.join(SPIKE_ROOT, "target", "idl", "sp3_crank.json");
const SO_PATH = path.join(SPIKE_ROOT, "target", "deploy", "sp3_crank.so");
const PROGRAM_KEYPAIR_PATH = path.join(SPIKE_ROOT, "target", "deploy", "sp3_crank-keypair.json");
const LIB_RS_PATH = path.join(SPIKE_ROOT, "programs", "sp3-crank", "src", "lib.rs");

// IMPORTANT: @magicblock-labs/ephemeral-rollups-sdk@0.20.1 exports `HYDRA_PROGRAM_ID` pointing to
// the base-layer Hydra program (`Hydra17i1feui9deaxu6d1TzSQMRNHeBRkDR1Awy7zea`), NOT the ER
// Hydra program. Ephemeral cranks must use `hydra_api::ephemeral::ID`:
const HYDRA_EPHEMERAL_PROGRAM_ID = new PublicKey("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");

const COUNTER_SEED = Buffer.from("counter");
const SIM_BASE_SEED = Buffer.from("sim_base");
const CRANK_SEED_PREFIX = Buffer.from("crank");

const LOCALNET_VALIDATOR = new PublicKey("mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev");
const DEVNET_EU_VALIDATOR = new PublicKey("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e");

const MAX_HYDRA_CU_LIMIT = 1_400_000;

interface BenchConfig {
  env: "local" | "devnet";
  l1RpcUrl: string;
  l1WsUrl: string;
  erRpcUrl: string;
  erWsUrl: string;
  routerRpcUrl: string | null;
  erValidator: PublicKey;
  walletPath: string;
  durationSec: number;
  intervalSlotsOverride: number | null;
  deploy: boolean;
  undelegate: boolean;
  skipReliability: boolean;
  skipAccounts: boolean;
  skipCu: boolean;
  maxAccountProbe: number;
  commitment: Commitment;
  outPath: string;
}

interface DecodedCounter {
  authority: PublicKey;
  nonce: bigint;
  crank: PublicKey;
  count: bigint;
  startSlot: bigint;
  intervalSlots: bigint;
  firstSlot: bigint;
  lastSlot: bigint;
  lastUnixTs: bigint;
  workIters: number;
  totalIncomeAccrued: bigint;
  bump: number;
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

interface TickObservation {
  count: number;
  receivedAtMs: number;
  slot: number;
  expectedSlot: number;
  slotLag: number;
  unixTs: number;
  source: "ws" | "poll";
  interTickSlots: number | null;
  interTickMs: number | null;
  gridOffsetMs: number;
}

interface CuProbeResult {
  workIters: number;
  numBases: number;
  cuLimit: number;
  succeeded: boolean;
  computeUnitsConsumed: number | null;
  computeBudgetIxEmitted: boolean | null;
  txSignature: string | null;
  error: string | null;
  elapsedMs: number;
}

interface AccountProbeResult {
  numBases: number;
  totalMetas: number;
  workIters: number;
  succeeded: boolean;
  computeUnitsConsumed: number | null;
  txSignature: string | null;
  stageFailed: "none" | "schedule" | "trigger";
  error: string | null;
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

  const rawEnv = args.get("env") ?? process.env.SP3_ENV ?? "local";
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
  const erValidator = new PublicKey(rawValidator);

  const walletPath = expandHome(
    args.get("wallet") ?? process.env.WALLET_PATH ?? "~/.config/solana/id.json",
  );

  const durationSec = Number(args.get("duration") ?? process.env.SP3_DURATION_SEC ?? "300");
  const rawInterval = args.get("interval-slots") ?? process.env.SP3_INTERVAL_SLOTS;
  const intervalSlotsOverride = rawInterval !== undefined ? Number(rawInterval) : null;
  const maxAccountProbe = Number(args.get("max-accounts") ?? "32");

  const deploy = flags.has("deploy") || process.env.SP3_DEPLOY === "1";
  const undelegate = !flags.has("skip-undelegate") && process.env.SP3_SKIP_UNDELEGATE !== "1";
  const skipReliability = flags.has("skip-reliability");
  const skipAccounts = flags.has("skip-accounts");
  const skipCu = flags.has("skip-cu");

  const rawCommitment = args.get("commitment") ?? process.env.SP3_COMMITMENT ?? "confirmed";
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
    args.get("out") ?? process.env.SP3_OUT ?? path.join("results", `sp3-${env}-${stamp}.json`),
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
    durationSec,
    intervalSlotsOverride,
    deploy,
    undelegate,
    skipReliability,
    skipAccounts,
    skipCu,
    maxAccountProbe,
    commitment: rawCommitment,
    outPath,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      `IDL not found at ${IDL_PATH}. Build first (pnpm run build:program) or pass --deploy.`,
    );
  }
  console.log("[setup] Building sp3_crank program with Anchor...");
  execFileSync("anchor", ["build", "--tools-version", "v1.52", "--arch", "v0"], {
    cwd: SPIKE_ROOT,
    stdio: "inherit",
  });
}

function loadIdl(): Idl {
  return JSON.parse(fs.readFileSync(IDL_PATH, "utf8")) as Idl;
}

function verifyProgramIdConsistency(idl: Idl): PublicKey {
  const idlAddr = (idl as { address?: string }).address;
  if (!idlAddr) {
    throw new Error(`IDL at ${IDL_PATH} missing top-level "address" field`);
  }
  const rustId = readRustDeclareId();
  if (idlAddr !== rustId) {
    throw new Error(`Program ID mismatch: IDL=${idlAddr} vs lib.rs=${rustId}`);
  }
  if (fs.existsSync(PROGRAM_KEYPAIR_PATH)) {
    const kpId = loadKeypair(PROGRAM_KEYPAIR_PATH).publicKey.toBase58();
    if (kpId !== idlAddr) {
      throw new Error(`Program ID mismatch: keypair=${kpId} vs IDL=${idlAddr}`);
    }
  }
  return new PublicKey(idlAddr);
}

async function ensureProgramDeployed(
  l1Conn: Connection,
  config: BenchConfig,
  programId: PublicKey,
): Promise<{ deployedNow: boolean; binaryBytes: number | null }> {
  const existing = await l1Conn.getAccountInfo(programId, "confirmed");
  if (existing?.executable) {
    console.log(`[setup] Program ${programId.toBase58()} already deployed on L1.`);
    return {
      deployedNow: false,
      binaryBytes: fs.existsSync(SO_PATH) ? fs.statSync(SO_PATH).size : null,
    };
  }
  if (!config.deploy) {
    throw new Error(`Program ${programId.toBase58()} not deployed on L1; re-run with --deploy.`);
  }
  const binaryBytes = fs.statSync(SO_PATH).size;
  console.log(
    `[setup] Deploying ${programId.toBase58()} (${(binaryBytes / 1024).toFixed(1)} KB) to ${config.l1RpcUrl}...`,
  );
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
    ],
    { cwd: SPIKE_ROOT, stdio: "inherit" },
  );
  return { deployedNow: true, binaryBytes };
}

function deriveCounterPda(programId: PublicKey, authority: PublicKey, nonce: bigint): PublicKey {
  const nonceBuf = Buffer.alloc(8);
  nonceBuf.writeBigUInt64LE(nonce);
  return PublicKey.findProgramAddressSync(
    [COUNTER_SEED, authority.toBuffer(), nonceBuf],
    programId,
  )[0];
}

function deriveSimBasePda(programId: PublicKey, counter: PublicKey, baseIdx: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [SIM_BASE_SEED, counter.toBuffer(), Buffer.from([baseIdx])],
    programId,
  )[0];
}

function deriveEphemeralCrankPda(sponsor: PublicKey, seed: Buffer): PublicKey {
  return PublicKey.findProgramAddressSync(
    [CRANK_SEED_PREFIX, sponsor.toBuffer(), seed],
    HYDRA_EPHEMERAL_PROGRAM_ID,
  )[0];
}

function decodeCounter(data: Buffer): DecodedCounter {
  if (data.length < 141) {
    throw new Error(`Counter account too short: ${data.length} bytes (expected >= 141)`);
  }
  let off = 8; // skip Anchor discriminator
  const authority = new PublicKey(data.subarray(off, off + 32));
  off += 32;
  const nonce = data.readBigUInt64LE(off);
  off += 8;
  const crank = new PublicKey(data.subarray(off, off + 32));
  off += 32;
  const count = data.readBigUInt64LE(off);
  off += 8;
  const startSlot = data.readBigUInt64LE(off);
  off += 8;
  const intervalSlots = data.readBigUInt64LE(off);
  off += 8;
  const firstSlot = data.readBigUInt64LE(off);
  off += 8;
  const lastSlot = data.readBigUInt64LE(off);
  off += 8;
  const lastUnixTs = data.readBigInt64LE(off);
  off += 8;
  const workIters = data.readUInt32LE(off);
  off += 4;
  const totalIncomeAccrued = data.readBigUInt64LE(off);
  off += 8;
  const bump = data.readUInt8(off);
  return {
    authority,
    nonce,
    crank,
    count,
    startSlot,
    intervalSlots,
    firstSlot,
    lastSlot,
    lastUnixTs,
    workIters,
    totalIncomeAccrued,
    bump,
  };
}

function computePercentiles(values: number[]): Percentiles {
  if (values.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q: number) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return sorted[idx];
  };
  const mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(3)),
    p50: Number(pick(0.5).toFixed(3)),
    p95: Number(pick(0.95).toFixed(3)),
    p99: Number(pick(0.99).toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
    mean: Number(mean.toFixed(3)),
  };
}

async function sendAndConfirm(
  conn: Connection,
  payer: Keypair,
  ixs: TransactionInstruction[],
  commitment: Commitment = "confirmed",
  extraSigners: Keypair[] = [],
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash(commitment);
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight });
  for (const ix of ixs) tx.add(ix);
  tx.sign(payer, ...extraSigners);
  const sig = await conn.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    preflightCommitment: commitment,
    maxRetries: 3,
  });
  const start = Date.now();
  while (Date.now() - start < 45_000) {
    const statuses = await conn.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const st = statuses.value[0];
    if (st) {
      if (st.err) {
        throw new Error(`Transaction ${sig} failed: ${JSON.stringify(st.err)}`);
      }
      if (
        st.confirmationStatus === "confirmed" ||
        st.confirmationStatus === "finalized" ||
        (commitment === "processed" && st.confirmationStatus === "processed")
      ) {
        return sig;
      }
    }
    await sleep(100);
  }
  throw new Error(`Timed out confirming transaction ${sig}`);
}

async function waitForErDelegated(
  erConn: Connection,
  l1Conn: Connection,
  pda: PublicKey,
  programId: PublicKey,
  timeoutMs = 20_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const [l1Info, erInfo] = await Promise.all([
      l1Conn.getAccountInfo(pda, "confirmed"),
      erConn.getAccountInfo(pda, "confirmed"),
    ]);
    if (
      l1Info?.owner.equals(DELEGATION_PROGRAM_ID) &&
      erInfo &&
      erInfo.owner.equals(programId) &&
      erInfo.data.length > 0
    ) {
      return;
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${pda.toBase58()} to appear delegated on ER`);
}

async function measureErSlotRate(
  erConn: Connection,
  probeSec = 3,
): Promise<{
  slotsPerSec: number;
  msPerSlot: number;
  startSlot: number;
  endSlot: number;
  elapsedSec: number;
}> {
  const t0a = performance.now();
  const s0 = await erConn.getSlot("confirmed");
  const t0b = performance.now();
  const t0 = (t0a + t0b) / 2;

  await sleep(probeSec * 1000);

  const t1a = performance.now();
  const s1 = await erConn.getSlot("confirmed");
  const t1b = performance.now();
  const t1 = (t1a + t1b) / 2;

  const elapsedSec = (t1 - t0) / 1000;
  const deltaSlots = s1 - s0;
  if (deltaSlots <= 0) {
    throw new Error(`ER slot clock did not advance during ${probeSec}s probe (slot=${s0})`);
  }
  const slotsPerSec = deltaSlots / elapsedSec;
  const msPerSlot = 1000 / slotsPerSec;
  return {
    slotsPerSec: Number(slotsPerSec.toFixed(3)),
    msPerSlot: Number(msPerSlot.toFixed(3)),
    startSlot: s0,
    endSlot: s1,
    elapsedSec: Number(elapsedSec.toFixed(3)),
  };
}

async function inspectCrankTx(
  erConn: Connection,
  crankPda: PublicKey,
  targetProgramId: PublicKey,
  maxAttempts = 8,
): Promise<{
  signature: string | null;
  computeUnitsConsumed: number | null;
  computeBudgetIxEmitted: boolean | null;
  logMessages: string[] | null;
}> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const sigs = await erConn.getSignaturesForAddress(crankPda, { limit: 15 }, "confirmed");
    for (const entry of sigs) {
      if (entry.err) continue;
      const tx = await erConn.getTransaction(entry.signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (!tx?.meta) continue;
      const msg = tx.transaction.message;
      const keys = msg.getAccountKeys().staticAccountKeys;
      const compiled = msg.compiledInstructions;
      const invokesTarget = compiled.some((ix) => keys[ix.programIdIndex]?.equals(targetProgramId));
      const invokesHydra = compiled.some((ix) =>
        keys[ix.programIdIndex]?.equals(HYDRA_EPHEMERAL_PROGRAM_ID),
      );
      // Exclude Create/Cancel (which invoke sp3_crank -> CPI Hydra); Trigger txs have BOTH Hydra
      // and targetProgramId as top-level instructions.
      if (invokesHydra && invokesTarget) {
        const computeBudgetIxEmitted = compiled.some((ix) =>
          keys[ix.programIdIndex]?.equals(ComputeBudgetProgram.programId),
        );
        return {
          signature: entry.signature,
          computeUnitsConsumed: tx.meta.computeUnitsConsumed ?? null,
          computeBudgetIxEmitted,
          logMessages: tx.meta.logMessages ?? null,
        };
      }
    }
    if (attempt + 1 < maxAttempts) {
      await sleep(150);
    }
  }
  return {
    signature: null,
    computeUnitsConsumed: null,
    computeBudgetIxEmitted: null,
    logMessages: null,
  };
}

async function inspectAllTriggerCus(
  erConn: Connection,
  crankPda: PublicKey,
  targetProgramId: PublicKey,
  limit = 20,
): Promise<number[]> {
  const sigs = await erConn.getSignaturesForAddress(crankPda, { limit }, "confirmed");
  const cus: number[] = [];
  for (const entry of sigs) {
    if (entry.err) continue;
    const tx = await erConn.getTransaction(entry.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta?.computeUnitsConsumed) continue;
    const msg = tx.transaction.message;
    const keys = msg.getAccountKeys().staticAccountKeys;
    const compiled = msg.compiledInstructions;
    const invokesTarget = compiled.some((ix) => keys[ix.programIdIndex]?.equals(targetProgramId));
    const invokesHydra = compiled.some((ix) =>
      keys[ix.programIdIndex]?.equals(HYDRA_EPHEMERAL_PROGRAM_ID),
    );
    if (invokesHydra && invokesTarget) {
      cus.push(tx.meta.computeUnitsConsumed);
    }
  }
  return cus;
}

async function runSingleWorkProbe(
  erConn: Connection,
  erProgram: Program,
  authority: Keypair,
  counterPda: PublicKey,
  simBasePdas: PublicKey[],
  workIters: number,
  cuLimit: number,
  intervalSlots: number,
  timeoutMs = 5_000,
): Promise<CuProbeResult> {
  const t0 = performance.now();
  const seed = crypto.randomBytes(32);
  const crankPda = deriveEphemeralCrankPda(counterPda, seed);

  try {
    const ix = await erProgram.methods
      .scheduleTick({
        seed: Array.from(seed),
        intervalSlots: new BN(intervalSlots),
        iterations: new BN(1),
        cuLimit,
        workIters,
        useWorkIx: true,
      })
      .accounts({
        payer: authority.publicKey,
        counter: counterPda,
        crank: crankPda,
        vault: EPHEMERAL_VAULT_ID,
        magicProgram: MAGIC_PROGRAM_ID,
        hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
      })
      .remainingAccounts(
        simBasePdas.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
      )
      .instruction();
    await sendAndConfirm(erConn, authority, [ix], "confirmed");
  } catch (err) {
    return {
      workIters,
      numBases: simBasePdas.length,
      cuLimit,
      succeeded: false,
      computeUnitsConsumed: null,
      computeBudgetIxEmitted: null,
      txSignature: null,
      error: `schedule_failed: ${err instanceof Error ? err.message : String(err)}`,
      elapsedMs: Number((performance.now() - t0).toFixed(1)),
    };
  }

  let succeeded = false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await erConn.getAccountInfo(counterPda, "confirmed");
    if (info?.data) {
      const dec = decodeCounter(info.data);
      if (dec.count >= 1n) {
        succeeded = true;
        break;
      }
    }
    await sleep(120);
  }

  let txInfo = {
    signature: null as string | null,
    computeUnitsConsumed: null as number | null,
    computeBudgetIxEmitted: null as boolean | null,
    logMessages: null as string[] | null,
  };
  if (succeeded) {
    txInfo = await inspectCrankTx(erConn, crankPda, erProgram.programId);
  }

  // Always cancel the crank (whether exhausted or stuck) so ephemeral rent returns to `counterPda`!
  try {
    const cancelIx = await erProgram.methods
      .cancelCrank()
      .accounts({
        payer: authority.publicKey,
        counter: counterPda,
        crank: crankPda,
        vault: EPHEMERAL_VAULT_ID,
        magicProgram: MAGIC_PROGRAM_ID,
        hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
      })
      .instruction();
    await sendAndConfirm(erConn, authority, [cancelIx], "confirmed");
  } catch {
    // Cranker may have already closed an exhausted crank or cancel may fail if already gone.
  }

  return {
    workIters,
    numBases: simBasePdas.length,
    cuLimit,
    succeeded,
    computeUnitsConsumed: txInfo.computeUnitsConsumed,
    computeBudgetIxEmitted: txInfo.computeBudgetIxEmitted,
    txSignature: txInfo.signature,
    error: succeeded ? null : "trigger_timeout_or_cu_exceeded",
    elapsedMs: Number((performance.now() - t0).toFixed(1)),
  };
}

async function binarySearchCuLimit(
  label: string,
  erConn: Connection,
  erProgram: Program,
  authority: Keypair,
  counterPda: PublicKey,
  simBasePdas: PublicKey[],
  cuLimit: number,
  intervalSlots: number,
  initialStart: number,
): Promise<{
  cuLimit: number;
  maxWorkIters: number;
  maxCuConsumed: number | null;
  computeBudgetIxEmitted: boolean | null;
  firstFailingWorkIters: number;
  probes: CuProbeResult[];
}> {
  const probes: CuProbeResult[] = [];
  let lo = 0;
  let bestCu: number | null = null;
  let bestBudgetFlag: boolean | null = null;
  let hi = initialStart;

  console.log(`\n[cu-search:${label}] Starting exponential bracket (cu_limit=${cuLimit})...`);

  // Phase 1: exponential bracket until failure
  while (true) {
    const res = await runSingleWorkProbe(
      erConn,
      erProgram,
      authority,
      counterPda,
      simBasePdas,
      hi,
      cuLimit,
      intervalSlots,
      3_500,
    );
    probes.push(res);
    console.log(
      `  [bracket] work_iters=${hi} -> ${res.succeeded ? `OK (${res.computeUnitsConsumed ?? "?"} CU, budgetIx=${res.computeBudgetIxEmitted})` : `FAIL (${res.error})`}`,
    );
    if (res.succeeded) {
      lo = hi;
      bestCu = res.computeUnitsConsumed;
      bestBudgetFlag = res.computeBudgetIxEmitted;
      hi = hi * 2;
      if (hi > 200_000) {
        throw new Error(`CU search did not hit ceiling by work_iters=${hi}`);
      }
    } else {
      break;
    }
  }

  // Phase 2: binary search within (lo, hi) until exact integer ceiling (hi - lo <= 1)
  console.log(`[cu-search:${label}] Binary searching in (${lo}, ${hi})...`);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const res = await runSingleWorkProbe(
      erConn,
      erProgram,
      authority,
      counterPda,
      simBasePdas,
      mid,
      cuLimit,
      intervalSlots,
      3_500,
    );
    probes.push(res);
    console.log(
      `  [bsearch] work_iters=${mid} -> ${res.succeeded ? `OK (${res.computeUnitsConsumed ?? "?"} CU)` : `FAIL (${res.error})`}`,
    );
    if (res.succeeded) {
      lo = mid;
      bestCu = res.computeUnitsConsumed;
      bestBudgetFlag = res.computeBudgetIxEmitted;
    } else {
      hi = mid;
    }
  }

  console.log(
    `[cu-search:${label}] Done: max work_iters=${lo} (${bestCu ?? "?"} CU), first failing=${hi}`,
  );
  return {
    cuLimit,
    maxWorkIters: lo,
    maxCuConsumed: bestCu,
    computeBudgetIxEmitted: bestBudgetFlag,
    firstFailingWorkIters: hi,
    probes,
  };
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  ensureBuildArtifacts(config);
  const idl = loadIdl();
  const programId = verifyProgramIdConsistency(idl);

  const mainWallet = loadKeypair(config.walletPath);
  const l1Conn = new Connection(config.l1RpcUrl, {
    commitment: config.commitment,
    wsEndpoint: config.l1WsUrl,
  });
  const erConn = new Connection(config.erRpcUrl, {
    commitment: config.commitment,
    wsEndpoint: config.erWsUrl,
  });

  console.log(`[sp3] env=${config.env} programId=${programId.toBase58()}`);
  console.log(`[sp3] L1=${config.l1RpcUrl} ER=${config.erRpcUrl} (WS=${config.erWsUrl})`);
  console.log(`[sp3] validator=${config.erValidator.toBase58()}`);

  // 1. Deploy if needed
  const deployInfo = await ensureProgramDeployed(l1Conn, config, programId);

  // 2. Measure live ER slot rate
  const slotRate = await measureErSlotRate(erConn, 3);
  const intervalSlots =
    config.intervalSlotsOverride ?? Math.max(1, Math.round(1000 / slotRate.msPerSlot));
  const targetPeriodMs = intervalSlots * slotRate.msPerSlot;
  console.log(
    `[sp3] Measured ER slot rate: ${slotRate.slotsPerSec} slots/s (${slotRate.msPerSlot} ms/slot) -> 1 Hz interval_slots=${intervalSlots} (~${targetPeriodMs.toFixed(1)} ms)`,
  );

  // Create ephemeral authority for this benchmark run and fund it on L1
  const authority = Keypair.generate();
  const fundingSol = config.env === "local" ? 2.0 : 0.15;
  const fundingLamports = Math.round(fundingSol * LAMPORTS_PER_SOL);
  const walletBalance = await l1Conn.getBalance(mainWallet.publicKey, "confirmed");
  console.log(
    `[sp3] Main wallet ${mainWallet.publicKey.toBase58()} balance: ${(walletBalance / LAMPORTS_PER_SOL).toFixed(4)} SOL`,
  );
  if (walletBalance < fundingLamports + 0.01 * LAMPORTS_PER_SOL) {
    throw new Error(
      `Insufficient L1 balance (${(walletBalance / LAMPORTS_PER_SOL).toFixed(4)} SOL); need at least ${(fundingSol + 0.01).toFixed(3)} SOL.`,
    );
  }

  const l1Provider = new AnchorProvider(l1Conn, new Wallet(authority), {
    commitment: config.commitment,
  });
  const erProvider = new AnchorProvider(erConn, new Wallet(authority), {
    commitment: config.commitment,
  });
  const l1Program = new Program(idl, l1Provider);
  const erProgram = new Program(idl, erProvider);

  const report: Record<string, unknown> = {
    meta: {
      timestamp: new Date().toISOString(),
      env: config.env,
      programId: programId.toBase58(),
      hydraEphemeralProgramId: HYDRA_EPHEMERAL_PROGRAM_ID.toBase58(),
      l1RpcUrl: config.l1RpcUrl,
      erRpcUrl: config.erRpcUrl,
      erValidator: config.erValidator.toBase58(),
      deployInfo,
      slotRate,
      intervalSlots,
      targetPeriodMs: Number(targetPeriodMs.toFixed(2)),
      durationSec: config.durationSec,
    },
  };

  try {
    // Fund temporary authority on L1
    await sendAndConfirm(
      l1Conn,
      mainWallet,
      [
        SystemProgram.transfer({
          fromPubkey: mainWallet.publicKey,
          toPubkey: authority.publicKey,
          lamports: fundingLamports,
        }),
      ],
      "confirmed",
    );

    // =========================================================================
    // PHASE 1: Direct-call rejection + 5-min 1 Hz tick reliability + Cancel
    // =========================================================================
    if (!config.skipReliability) {
      console.log(`\n=== PHASE 1: 1 Hz Tick Reliability (${config.durationSec}s) + Cancel ===`);
      const nonce1 = BigInt(Date.now());
      const counter1 = deriveCounterPda(programId, authority.publicKey, nonce1);

      const initIx = await l1Program.methods
        .initialize(new BN(nonce1.toString()), 2, 1)
        .accounts({
          user: authority.publicKey,
          counter: counter1,
          systemProgram: SystemProgram.programId,
        })
        .instruction();
      await sendAndConfirm(l1Conn, authority, [initIx], "confirmed");

      const delIx = await l1Program.methods
        .delegateCounter(new BN(nonce1.toString()))
        .accounts({
          payer: authority.publicKey,
          pda: counter1,
        })
        .remainingAccounts([{ pubkey: config.erValidator, isSigner: false, isWritable: false }])
        .instruction();
      await sendAndConfirm(l1Conn, authority, [delIx], "confirmed");
      await waitForErDelegated(erConn, l1Conn, counter1, programId);

      const erInfoBefore = await erConn.getAccountInfo(counter1, "confirmed");
      const lamportsBeforeSchedule = erInfoBefore?.lamports ?? 0;

      // 1a. Verify direct call to `tick()` is rejected by `require_hydra_crank`
      let directCallRejected = false;
      let directCallError = "";
      try {
        const directIx = await erProgram.methods
          .tick()
          .accounts({
            counter: counter1,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          })
          .instruction();
        await sendAndConfirm(erConn, authority, [directIx], "confirmed");
      } catch (err) {
        directCallRejected = true;
        directCallError = err instanceof Error ? err.message : String(err);
      }
      console.log(
        `[phase1] Direct tick() call rejected: ${directCallRejected} (${directCallError.slice(0, 120)})`,
      );
      if (!directCallRejected) {
        throw new Error("SECURITY FAILURE: direct tick() call succeeded without Hydra crank!");
      }

      // 1b. Schedule infinite 1 Hz crank (`iterations = 0`) and observe for `durationSec`
      const seed1 = crypto.randomBytes(32);
      const crank1 = deriveEphemeralCrankPda(counter1, seed1);

      const observations: TickObservation[] = [];
      const seenCounts = new Set<number>();
      let firstTickWallMs: number | null = null;
      let startSlotNum = 0;

      const recordAccountData = (data: Buffer, source: "ws" | "poll") => {
        const nowMs = performance.now();
        const dec = decodeCounter(data);
        const countNum = Number(dec.count);
        if (countNum <= 0 || seenCounts.has(countNum)) return;
        seenCounts.add(countNum);

        if (startSlotNum === 0) {
          startSlotNum = Number(dec.startSlot);
        }
        if (firstTickWallMs === null) {
          firstTickWallMs = nowMs;
        }
        const prev = observations.length > 0 ? observations[observations.length - 1] : null;
        const slot = Number(dec.lastSlot);
        const expectedSlot = startSlotNum + (countNum - 1) * intervalSlots;
        const slotLag = slot - expectedSlot;
        const interTickSlots = prev ? slot - prev.slot : null;
        const interTickMs = prev ? Number((nowMs - prev.receivedAtMs).toFixed(2)) : null;
        const gridOffsetMs = Number(
          (nowMs - firstTickWallMs - (countNum - 1) * targetPeriodMs).toFixed(2),
        );

        observations.push({
          count: countNum,
          receivedAtMs: Number(nowMs.toFixed(2)),
          slot,
          expectedSlot,
          slotLag,
          unixTs: Number(dec.lastUnixTs),
          source,
          interTickSlots,
          interTickMs,
          gridOffsetMs,
        });
      };

      const subId = erConn.onAccountChange(
        counter1,
        (info: AccountInfo<Buffer>) => recordAccountData(info.data, "ws"),
        config.commitment,
      );

      const scheduleAtWallMs = performance.now();
      const schedIx = await erProgram.methods
        .scheduleTick({
          seed: Array.from(seed1),
          intervalSlots: new BN(intervalSlots),
          iterations: new BN(0), // 0 = infinite until cancelled
          cuLimit: 0,
          workIters: 0,
          useWorkIx: false,
        })
        .accounts({
          payer: authority.publicKey,
          counter: counter1,
          crank: crank1,
          vault: EPHEMERAL_VAULT_ID,
          magicProgram: MAGIC_PROGRAM_ID,
          hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
        })
        .instruction();
      await sendAndConfirm(erConn, authority, [schedIx], "confirmed");

      const erInfoAfterSched = await erConn.getAccountInfo(counter1, "confirmed");
      const lamportsAfterSchedule = erInfoAfterSched?.lamports ?? 0;
      const crankRentLamports = lamportsBeforeSchedule - lamportsAfterSchedule;
      if (erInfoAfterSched?.data) {
        startSlotNum = Number(decodeCounter(erInfoAfterSched.data).startSlot);
      }
      console.log(
        `[phase1] Crank ${crank1.toBase58()} scheduled (startSlot=${startSlotNum}, intervalSlots=${intervalSlots}, rent=${crankRentLamports} lamports). Collecting for ${config.durationSec}s...`,
      );

      const expectedTicksTarget = Math.max(1, config.durationSec);
      const runStartMs = performance.now();
      let lastLogSec = -1;

      while (true) {
        await sleep(250);
        const info = await erConn.getAccountInfo(counter1, "confirmed");
        if (info?.data) {
          recordAccountData(info.data, "poll");
        }
        const elapsedSec = (performance.now() - runStartMs) / 1000;
        const secBucket = Math.floor(elapsedSec / 30);
        if (secBucket > lastLogSec) {
          lastLogSec = secBucket;
          const latest = observations[observations.length - 1];
          console.log(
            `  [phase1 t=${elapsedSec.toFixed(1)}s] ticks=${observations.length}/${expectedTicksTarget}` +
              (latest
                ? ` lastSlot=${latest.slot} lag=${latest.slotLag}slots gridOffset=${latest.gridOffsetMs}ms`
                : " (waiting for first tick...)"),
          );
        }
        // Stop once we have reached BOTH the target duration and target ticks (or +15s safety timeout)
        if (
          (elapsedSec >= config.durationSec + 1 && observations.length >= expectedTicksTarget) ||
          elapsedSec >= config.durationSec + 15
        ) {
          break;
        }
      }

      await erConn.removeAccountChangeListener(subId);

      // Compute final onchain count right before cancel
      const preCancelInfo = await erConn.getAccountInfo(counter1, "confirmed");
      const preCancelDec = preCancelInfo?.data ? decodeCounter(preCancelInfo.data) : null;
      const finalOnchainCount = preCancelDec ? Number(preCancelDec.count) : 0;
      const finalOnchainSlot = preCancelDec ? Number(preCancelDec.lastSlot) : 0;
      const currentErSlotAtEnd = await erConn.getSlot("confirmed");
      const scheduledTicksBySlot =
        currentErSlotAtEnd >= startSlotNum
          ? Math.floor((currentErSlotAtEnd - startSlotNum) / intervalSlots) + 1
          : 0;

      // Inspect CUs of recent minimal `tick()` trigger transactions BEFORE cancel
      const minimalTickCus = await inspectAllTriggerCus(erConn, crank1, programId, 20);

      // 1c. Cancel the live infinite crank and verify rent refund + stoppage
      const cancelIx = await erProgram.methods
        .cancelCrank()
        .accounts({
          payer: authority.publicKey,
          counter: counter1,
          crank: crank1,
          vault: EPHEMERAL_VAULT_ID,
          magicProgram: MAGIC_PROGRAM_ID,
          hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
        })
        .instruction();
      const cancelSig = await sendAndConfirm(erConn, authority, [cancelIx], "confirmed");

      const postCancelCounterInfo = await erConn.getAccountInfo(counter1, "confirmed");
      const postCancelCrankInfo = await erConn.getAccountInfo(crank1, "confirmed");
      const postCancelDec = postCancelCounterInfo?.data
        ? decodeCounter(postCancelCounterInfo.data)
        : null;
      const countAtCancel = postCancelDec ? Number(postCancelDec.count) : 0;
      const lamportsAfterCancel = postCancelCounterInfo?.lamports ?? 0;
      const refundedLamports = lamportsAfterCancel - lamportsAfterSchedule;

      console.log(
        `[phase1] Cancelled crank (sig=${cancelSig.slice(0, 12)}...): crankClosed=${postCancelCrankInfo === null || postCancelCrankInfo.data.length === 0}, refunded=${refundedLamports}/${crankRentLamports} lamports, countAtCancel=${countAtCancel}`,
      );

      // Wait 5 seconds and confirm zero additional ticks occur
      await sleep(5_000);
      const afterWaitInfo = await erConn.getAccountInfo(counter1, "confirmed");
      const countAfterCancelWait = afterWaitInfo?.data
        ? Number(decodeCounter(afterWaitInfo.data).count)
        : -1;
      const strayTicksAfterCancel = countAfterCancelWait - countAtCancel;
      console.log(
        `[phase1] After 5s post-cancel wait: count=${countAfterCancelWait} (stray=${strayTicksAfterCancel})`,
      );

      // 1d. Re-schedule a short 2-iteration crank using the refunded rent to verify reuse + exhaustion
      const seedReuse = crypto.randomBytes(32);
      const crankReuse = deriveEphemeralCrankPda(counter1, seedReuse);
      const reuseIx = await erProgram.methods
        .scheduleTick({
          seed: Array.from(seedReuse),
          intervalSlots: new BN(Math.min(intervalSlots, 5)),
          iterations: new BN(2),
          cuLimit: 0,
          workIters: 0,
          useWorkIx: false,
        })
        .accounts({
          payer: authority.publicKey,
          counter: counter1,
          crank: crankReuse,
          vault: EPHEMERAL_VAULT_ID,
          magicProgram: MAGIC_PROGRAM_ID,
          hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
        })
        .instruction();
      await sendAndConfirm(erConn, authority, [reuseIx], "confirmed");
      await sleep(2_500);
      const reuseAfterInfo = await erConn.getAccountInfo(counter1, "confirmed");
      const reuseCount = reuseAfterInfo?.data
        ? Number(decodeCounter(reuseAfterInfo.data).count)
        : 0;
      console.log(`[phase1] Re-scheduled 2-tick crank after cancel: executed=${reuseCount}/2`);

      // Compute reliability stats
      const slotLags = observations.map((o) => o.slotLag);
      const slotLagMs = observations.map((o) =>
        Number((o.slotLag * slotRate.msPerSlot).toFixed(2)),
      );
      const interTickSlotsList = observations
        .map((o) => o.interTickSlots)
        .filter((v): v is number => v !== null);
      const interTickMsList = observations
        .map((o) => o.interTickMs)
        .filter((v): v is number => v !== null);
      const interTickJitterMs = interTickMsList.map((ms) =>
        Number(Math.abs(ms - 1000.0).toFixed(2)),
      );
      const gridOffsetsVs1000Ms = observations.map((o) =>
        firstTickWallMs !== null
          ? Number((o.receivedAtMs - firstTickWallMs - (o.count - 1) * 1000.0).toFixed(2))
          : 0,
      );
      const absGridOffsetsVs1000Ms = gridOffsetsVs1000Ms.map((v) => Math.abs(v));
      const gridOffsetsMs = observations.map((o) => o.gridOffsetMs);
      const absGridOffsetsMs = observations.map((o) => Math.abs(o.gridOffsetMs));

      const wsObserved = observations.filter((o) => o.source === "ws").length;
      const pollObserved = observations.filter((o) => o.source === "poll").length;
      const coalescedOrMissedObs = finalOnchainCount - observations.length;

      const firstObs = observations[0];
      const lastObs = observations[observations.length - 1];
      const wallSpanSec =
        firstObs && lastObs ? (lastObs.receivedAtMs - firstObs.receivedAtMs) / 1000 : 0;
      const slotSpan = firstObs && lastObs ? lastObs.slot - firstObs.slot : 0;
      const expectedSlotSpan =
        firstObs && lastObs ? (lastObs.count - firstObs.count) * intervalSlots : 0;
      const cumulativeSlotDrift = slotSpan - expectedSlotSpan;
      const cumulativeWallDriftMs =
        firstObs && lastObs
          ? Number(
              (
                lastObs.receivedAtMs -
                firstObs.receivedAtMs -
                (lastObs.count - firstObs.count) * 1000
              ).toFixed(2),
            )
          : 0;

      // Count skipped / late intervals (interTickSlots > intervalSlots)
      const exactIntervalCount = interTickSlotsList.filter((s) => s === intervalSlots).length;
      const missedTicks = Math.max(0, scheduledTicksBySlot - finalOnchainCount);

      report.reliability = {
        counterPda: counter1.toBase58(),
        crankPda: crank1.toBase58(),
        directCallRejected,
        directCallError,
        startSlot: startSlotNum,
        endErSlot: currentErSlotAtEnd,
        lastExecutedSlot: finalOnchainSlot,
        intervalSlots,
        targetPeriodMs: Number(targetPeriodMs.toFixed(2)),
        scheduledTicksBySlot,
        executedTicksOnchain: finalOnchainCount,
        missedTicks,
        observedTicks: observations.length,
        wsObserved,
        pollObserved,
        coalescedOrMissedObs,
        exactIntervalCount,
        totalIntervals: interTickSlotsList.length,
        wallSpanSec: Number(wallSpanSec.toFixed(3)),
        slotSpan,
        expectedSlotSpan,
        cumulativeSlotDrift,
        cumulativeWallDriftMs,
        slotLagSlots: computePercentiles(slotLags),
        slotLagMs: computePercentiles(slotLagMs),
        interTickSlots: computePercentiles(interTickSlotsList),
        interTickMs: computePercentiles(interTickMsList),
        interTickAbsJitterMs: computePercentiles(interTickJitterMs),
        gridOffsetVs1000Ms: computePercentiles(gridOffsetsVs1000Ms),
        absGridOffsetVs1000Ms: computePercentiles(absGridOffsetsVs1000Ms),
        gridOffsetMs: computePercentiles(gridOffsetsMs),
        absGridOffsetMs: computePercentiles(absGridOffsetsMs),
        erSlotRateDuringRun: wallSpanSec > 0 ? Number((slotSpan / wallSpanSec).toFixed(4)) : null,
        erMsPerSlotDuringRun:
          slotSpan > 0 ? Number(((wallSpanSec * 1000) / slotSpan).toFixed(4)) : null,
        minimalTickCu: computePercentiles(minimalTickCus),
        cancellation: {
          cancelSig,
          crankClosed: postCancelCrankInfo === null || postCancelCrankInfo.data.length === 0,
          lamportsBeforeSchedule,
          lamportsAfterSchedule,
          crankRentLamports,
          lamportsAfterCancel,
          refundedLamports,
          exactRentRefunded: refundedLamports === crankRentLamports,
          countAtCancel,
          countAfterCancelWait,
          strayTicksAfterCancel,
          rescheduleAfterCancelExecuted: reuseCount,
          rescheduleAfterCancelTarget: 2,
        },
        scheduleToFirstTickMs: firstObs
          ? Number((firstObs.receivedAtMs - scheduleAtWallMs).toFixed(2))
          : null,
      };
    }

    // =========================================================================
    // PHASE 2 & 3: Setup delegated SimBase accounts for account-fanout & CU search
    // =========================================================================
    if (!config.skipAccounts || !config.skipCu) {
      const numBasesToSetup = config.skipAccounts ? 6 : Math.max(12, config.maxAccountProbe);
      console.log(
        `\n=== SETUP PHASES 2 & 3: Initializing & delegating ${numBasesToSetup} SimBase PDAs ===`,
      );
      const nonce2 = BigInt(Date.now() + 1);
      const counter2 = deriveCounterPda(programId, authority.publicKey, nonce2);

      // Pre-fund Counter2 for max accounts + 2 cranks headroom (so even if one crank fails to cancel,
      // the next probe still has rent)
      const init2Ix = await l1Program.methods
        .initialize(new BN(nonce2.toString()), Math.min(64, numBasesToSetup + 2), 4)
        .accounts({
          user: authority.publicKey,
          counter: counter2,
          systemProgram: SystemProgram.programId,
        })
        .instruction();
      await sendAndConfirm(l1Conn, authority, [init2Ix], "confirmed");

      const simBasePdas: PublicKey[] = [];
      for (let i = 0; i < numBasesToSetup; i++) {
        simBasePdas.push(deriveSimBasePda(programId, counter2, i));
      }

      // Batch init_sim_base (6 per tx)
      for (let i = 0; i < numBasesToSetup; i += 6) {
        const ixs: TransactionInstruction[] = [];
        for (let j = i; j < Math.min(i + 6, numBasesToSetup); j++) {
          ixs.push(
            await l1Program.methods
              .initSimBase(j)
              .accounts({
                user: authority.publicKey,
                counter: counter2,
                simBase: simBasePdas[j],
                systemProgram: SystemProgram.programId,
              })
              .instruction(),
          );
        }
        await sendAndConfirm(l1Conn, authority, ixs, "confirmed");
      }

      // Delegate Counter2 first, then delegate SimBase PDAs (3 per tx)
      const del2Ix = await l1Program.methods
        .delegateCounter(new BN(nonce2.toString()))
        .accounts({
          payer: authority.publicKey,
          pda: counter2,
        })
        .remainingAccounts([{ pubkey: config.erValidator, isSigner: false, isWritable: false }])
        .instruction();
      await sendAndConfirm(l1Conn, authority, [del2Ix], "confirmed");

      for (let i = 0; i < numBasesToSetup; i += 3) {
        const ixs: TransactionInstruction[] = [];
        for (let j = i; j < Math.min(i + 3, numBasesToSetup); j++) {
          ixs.push(
            await l1Program.methods
              .delegateSimBase(j)
              .accounts({
                payer: authority.publicKey,
                counter: counter2,
                pda: simBasePdas[j],
              })
              .remainingAccounts([
                { pubkey: config.erValidator, isSigner: false, isWritable: false },
              ])
              .instruction(),
          );
        }
        await sendAndConfirm(l1Conn, authority, ixs, "confirmed");
      }

      await waitForErDelegated(erConn, l1Conn, counter2, programId);
      for (const pda of simBasePdas) {
        await waitForErDelegated(erConn, l1Conn, pda, programId);
      }
      console.log(`[setup2] Counter2 + ${numBasesToSetup} SimBase PDAs delegated and ready on ER.`);

      // Fast probe interval (~4 slots locally = 200ms, ~20 slots on devnet = 200ms)
      const probeIntervalSlots = Math.max(2, Math.round(intervalSlots / 5));

      // =======================================================================
      // PHASE 2: Account-count fan-out ceiling (Snatchers room = 12 extra accounts)
      // =======================================================================
      if (!config.skipAccounts) {
        console.log("\n=== PHASE 2: Account Fan-Out Ceiling per Hydra Crank Tick ===");
        const accountProbes: AccountProbeResult[] = [];
        const testCounts = [1, 6, 12, 16, 20, 24, 28, numBasesToSetup].filter(
          (n, idx, arr) => n <= numBasesToSetup && arr.indexOf(n) === idx,
        );

        let highestPassing = 0;
        let lowestFailing: number | null = null;

        for (const m of testCounts) {
          const slice = simBasePdas.slice(0, m);
          const res = await runSingleWorkProbe(
            erConn,
            erProgram,
            authority,
            counter2,
            slice,
            m * 6,
            400_000,
            probeIntervalSlots,
            4_000,
          );
          const stageFailed = res.succeeded
            ? "none"
            : res.error?.startsWith("schedule_failed")
              ? "schedule"
              : "trigger";
          accountProbes.push({
            numBases: m,
            totalMetas: m + 2,
            workIters: m * 6,
            succeeded: res.succeeded,
            computeUnitsConsumed: res.computeUnitsConsumed,
            txSignature: res.txSignature,
            stageFailed,
            error: res.error,
          });
          console.log(
            `  [accounts] M=${m} bases (${m + 2} metas) -> ${res.succeeded ? `OK (${res.computeUnitsConsumed ?? "?"} CU)` : `FAIL at ${stageFailed} (${res.error?.slice(0, 100)})`}`,
          );
          if (res.succeeded) {
            highestPassing = Math.max(highestPassing, m);
          } else if (lowestFailing === null) {
            lowestFailing = m;
            break;
          }
        }

        // Refine exact account ceiling if we found a failure boundary
        if (lowestFailing !== null && lowestFailing - highestPassing > 1) {
          let lo = highestPassing;
          let hi = lowestFailing;
          while (hi - lo > 1) {
            const mid = Math.floor((lo + hi) / 2);
            const slice = simBasePdas.slice(0, mid);
            const res = await runSingleWorkProbe(
              erConn,
              erProgram,
              authority,
              counter2,
              slice,
              mid * 6,
              400_000,
              probeIntervalSlots,
              4_000,
            );
            const stageFailed = res.succeeded
              ? "none"
              : res.error?.startsWith("schedule_failed")
                ? "schedule"
                : "trigger";
            accountProbes.push({
              numBases: mid,
              totalMetas: mid + 2,
              workIters: mid * 6,
              succeeded: res.succeeded,
              computeUnitsConsumed: res.computeUnitsConsumed,
              txSignature: res.txSignature,
              stageFailed,
              error: res.error,
            });
            console.log(
              `  [accounts-bsearch] M=${mid} (${mid + 2} metas) -> ${res.succeeded ? `OK (${res.computeUnitsConsumed ?? "?"} CU)` : `FAIL at ${stageFailed}`}`,
            );
            if (res.succeeded) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
          highestPassing = lo;
          lowestFailing = hi;
        }

        report.accountFanout = {
          maxBasesTested: numBasesToSetup,
          maxSucceededBases: highestPassing,
          maxSucceededTotalMetas: highestPassing + 2,
          firstFailingBases: lowestFailing,
          probes: accountProbes,
        };
      }

      // =======================================================================
      // PHASE 3: Max Compute Per Tick Binary Search (6 SimBases = 36 pedestals)
      // =======================================================================
      if (!config.skipCu) {
        console.log(
          "\n=== PHASE 3: Max Compute Per Tick Binary Search (6 Bases = 36 Pedestals) ===",
        );
        const roomBases = simBasePdas.slice(0, 6);

        // Baseline: 1x Snatchers full-room tick (6 bases x 6 pedestals = 36 updates, cu_limit = 0)
        const roomBaseline = await runSingleWorkProbe(
          erConn,
          erProgram,
          authority,
          counter2,
          roomBases,
          36,
          0,
          probeIntervalSlots,
          4_000,
        );
        console.log(
          `[phase3] Snatchers 1x room baseline (6 bases, 36 pedestal updates, cu_limit=0): ${roomBaseline.succeeded ? `OK (${roomBaseline.computeUnitsConsumed ?? "?"} CU, budgetIx=${roomBaseline.computeBudgetIxEmitted})` : `FAIL (${roomBaseline.error})`}`,
        );

        // Binary search A: default cu_limit = 0 (inherits 200k CU / ix)
        const defaultBudgetSearch = await binarySearchCuLimit(
          "default-cu0",
          erConn,
          erProgram,
          authority,
          counter2,
          roomBases,
          0,
          probeIntervalSlots,
          100,
        );

        // Binary search B: explicit cu_limit = 1,400,000 (Hydra MAX_COMPUTE_UNIT_LIMIT)
        const maxBudgetSearch = await binarySearchCuLimit(
          "max-cu1.4M",
          erConn,
          erProgram,
          authority,
          counter2,
          roomBases,
          MAX_HYDRA_CU_LIMIT,
          probeIntervalSlots,
          Math.max(500, defaultBudgetSearch.maxWorkIters),
        );

        report.computeBudget = {
          numBases: 6,
          pedestalsPerBase: 6,
          snatchersRoomBaseline: roomBaseline,
          defaultCuLimitZero: defaultBudgetSearch,
          maxCuLimit1400k: maxBudgetSearch,
        };
      }

      // Optional undelegate of Counter2 (honest check, matching S-SP1)
      if (config.undelegate) {
        try {
          const undelIx = await erProgram.methods
            .undelegate()
            .accounts({
              payer: authority.publicKey,
              counter: counter2,
              magicContext: MAGIC_CONTEXT_ID,
              magicProgram: MAGIC_PROGRAM_ID,
            })
            .instruction();
          const undelSig = await sendAndConfirm(erConn, authority, [undelIx], "confirmed");
          let returnedToL1 = false;
          const deadline = Date.now() + 8_000;
          while (Date.now() < deadline) {
            const l1Info = await l1Conn.getAccountInfo(counter2, "confirmed");
            if (l1Info?.owner.equals(programId)) {
              returnedToL1 = true;
              break;
            }
            await sleep(250);
          }
          report.undelegateCheck = {
            signature: undelSig,
            returnedToL1,
          };
          console.log(
            `[cleanup] Undelegate tx=${undelSig.slice(0, 12)}... returnedToL1=${returnedToL1}`,
          );
        } catch (err) {
          report.undelegateCheck = {
            signature: null,
            returnedToL1: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    }
  } finally {
    // Sweep remaining L1 SOL back to main wallet
    try {
      const bal = await l1Conn.getBalance(authority.publicKey, "confirmed");
      const { blockhash, lastValidBlockHeight } = await l1Conn.getLatestBlockhash("confirmed");
      const dummy = new Transaction({
        feePayer: authority.publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(
        SystemProgram.transfer({
          fromPubkey: authority.publicKey,
          toPubkey: mainWallet.publicKey,
          lamports: 1,
        }),
      );
      const feeResp = await l1Conn.getFeeForMessage(dummy.compileMessage(), "confirmed");
      const fee = feeResp.value ?? 5_000;
      if (bal > fee) {
        const sweepSig = await sendAndConfirm(
          l1Conn,
          authority,
          [
            SystemProgram.transfer({
              fromPubkey: authority.publicKey,
              toPubkey: mainWallet.publicKey,
              lamports: bal - fee,
            }),
          ],
          "confirmed",
        );
        console.log(
          `[cleanup] Swept ${((bal - fee) / LAMPORTS_PER_SOL).toFixed(6)} SOL back to main wallet (${sweepSig.slice(0, 12)}...).`,
        );
      }
    } catch (err) {
      console.warn(
        `[cleanup] Sweep skipped/failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  fs.mkdirSync(path.dirname(config.outPath), { recursive: true });
  fs.writeFileSync(config.outPath, JSON.stringify(report, null, 2) + "\n");
  console.log(`\n[sp3] Report written to ${config.outPath}`);
}

main().catch((err) => {
  console.error("[sp3] Benchmark failed:", err);
  process.exit(1);
});
