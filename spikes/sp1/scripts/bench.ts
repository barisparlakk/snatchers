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
  type TransactionInstruction,
} from "@solana/web3.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_ROOT = path.resolve(__dirname, "..");

const POS_SEED = Buffer.from("pos");
const SESSION_TOKEN_SEED = Buffer.from("session_token_v2");
const LOCALNET_VALIDATOR = new PublicKey("mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev");
const DEVNET_EU_VALIDATOR = new PublicKey("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e");

// Arena bounds matching docs/GAME_DESIGN.md (1920x1280, step = 20px @ 10Hz = 200px/s).
const ARENA_MIN_X = 100;
const ARENA_MAX_X = 1800;
const ARENA_MIN_Y = 100;
const ARENA_STEP = 20;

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

interface PendingMove {
  tick: number;
  x: number;
  y: number;
  sentAtMs: number;
  signature: string | null;
  selfEchoed: boolean;
  selfCoalesced: boolean;
  peerEchoedBy: Set<number>;
  peerCoalescedBy: Set<number>;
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
  signatures: string[];
  pendingByCoord: Map<string, PendingMove>;
  pendingOrder: PendingMove[];
  highestSelfTick: number;
  highestPeerTickFrom: Map<number, number>;
  firstObservedSlot: bigint | null;
  firstObservedAtMs: number | null;
  lastObservedSlot: bigint | null;
  lastObservedAtMs: number | null;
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

function loadIdl(): Idl {
  const idlPath = path.join(SPIKE_ROOT, "target", "idl", "sp1_pos.json");
  if (!fs.existsSync(idlPath)) {
    throw new Error(`IDL not found at ${idlPath}. Build the program first: pnpm run build:program`);
  }
  return JSON.parse(fs.readFileSync(idlPath, "utf8")) as Idl;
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
  // Serpentine 20 px step path inside 1920x1280 so every (x, y) is unique per client
  // across >4,500 ticks while keeping realistic 200 px/s @ 10 Hz steps.
  const cols = Math.floor((ARENA_MAX_X - ARENA_MIN_X) / ARENA_STEP) + 1;
  const row = Math.floor(tick / cols);
  const colInRow = tick % cols;
  const col = row % 2 === 0 ? colInRow : cols - 1 - colInRow;
  const x = ARENA_MIN_X + col * ARENA_STEP;
  const y = ARENA_MIN_Y + ((row * 3 + clientIndex) % 55) * ARENA_STEP;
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

async function ensureProgramDeployed(
  config: BenchConfig,
  l1Connection: Connection,
  programId: PublicKey,
): Promise<void> {
  const existing = await l1Connection.getAccountInfo(programId, "confirmed");
  if (existing?.executable) {
    console.log(`[setup] Program ${programId.toBase58()} already deployed on L1.`);
    return;
  }
  if (!config.deploy) {
    throw new Error(
      `Program ${programId.toBase58()} is not deployed on ${config.l1RpcUrl}. Re-run with --deploy.`,
    );
  }

  const soPath = path.join(SPIKE_ROOT, "target", "deploy", "sp1_pos.so");
  const keypairPath = path.join(SPIKE_ROOT, "target", "deploy", "sp1_pos-keypair.json");
  if (!fs.existsSync(soPath) || !fs.existsSync(keypairPath)) {
    console.log("[setup] Building sp1_pos program with Anchor...");
    execFileSync("anchor", ["build", "--tools-version", "v1.52", "--arch", "v0"], {
      cwd: SPIKE_ROOT,
      stdio: "inherit",
    });
  }

  console.log(`[setup] Deploying ${soPath} to ${config.l1RpcUrl}...`);
  execFileSync(
    "solana",
    [
      "program",
      "deploy",
      soPath,
      "--program-id",
      keypairPath,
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

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const payer = loadKeypair(config.walletPath);
  const idl = loadIdl();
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

  // Check wallet balance; only airdrop on localnet.
  let balance = await l1Connection.getBalance(payer.publicKey, "confirmed");
  console.log(`[setup] L1 wallet balance: ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  if (config.env === "local" && balance < 5 * LAMPORTS_PER_SOL) {
    console.log("[setup] Requesting localnet airdrop of 10 SOL...");
    const sig = await l1Connection.requestAirdrop(payer.publicKey, 10 * LAMPORTS_PER_SOL);
    const bh = await l1Connection.getLatestBlockhash("confirmed");
    await l1Connection.confirmTransaction({ signature: sig, ...bh }, "confirmed");
    balance = await l1Connection.getBalance(payer.publicKey, "confirmed");
    console.log(`[setup] Localnet wallet balance: ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  } else if (config.env === "devnet" && balance < 0.05 * LAMPORTS_PER_SOL) {
    throw new Error(
      `Insufficient devnet SOL (${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL) for ${payer.publicKey.toBase58()}. Fund wallet before running devnet bench.`,
    );
  }

  await ensureProgramDeployed(config, l1Connection, programId);

  const l1Provider = new AnchorProvider(l1Connection, new Wallet(payer), {
    commitment: "confirmed",
  });
  const l1Program = new Program(idl, l1Provider);
  const sessionTokenManager = new SessionTokenManager(l1Provider.wallet, l1Connection);

  // Set up N clients on L1: fund -> initialize Pos -> create SessionTokenV2 -> delegate Pos.
  const clientFundingLamports =
    config.env === "local"
      ? Math.round(0.2 * LAMPORTS_PER_SOL)
      : Math.round(0.025 * LAMPORTS_PER_SOL);

  const clientSetups: Array<{
    index: number;
    authority: Keypair;
    sessionSigner: Keypair;
    posPda: PublicKey;
    sessionTokenPda: PublicKey;
  }> = [];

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

    clientSetups.push({
      index: i,
      authority,
      sessionSigner,
      posPda,
      sessionTokenPda,
    });
    console.log(
      `[setup] Client ${i}: authority=${authority.publicKey.toBase58().slice(0, 8)}... pos=${posPda.toBase58().slice(0, 8)}... session=${sessionTokenPda.toBase58().slice(0, 8)}... delegated`,
    );
  }

  // Resolve ER endpoint via Magic Router on devnet if user did not pin --er-rpc.
  let resolvedErRpc = config.erRpcUrl;
  let resolvedErWs = config.erWsUrl;
  if (
    config.env === "devnet" &&
    config.routerRpcUrl &&
    !process.argv.some((a) => a.startsWith("--er-rpc")) &&
    !process.env.ER_RPC_URL
  ) {
    try {
      const status = await queryRouterDelegationStatus(config.routerRpcUrl, clientSetups[0].posPda);
      if (status.isDelegated && status.fqdn) {
        resolvedErRpc = status.fqdn.replace(/\/$/, "");
        resolvedErWs = deriveWsUrl(resolvedErRpc, false);
        console.log(`[setup] Router resolved ER endpoint: ${resolvedErRpc} (WS: ${resolvedErWs})`);
      }
    } catch (err) {
      console.warn(`[setup] Router discovery failed (${String(err)}); using ${resolvedErRpc}`);
    }
  }

  const erConnection = new Connection(resolvedErRpc, {
    wsEndpoint: resolvedErWs,
    commitment: config.commitment,
  });
  const erVersion = await erConnection.getVersion();
  console.log(`[setup] ER version: ${JSON.stringify(erVersion)}`);

  // Wait until all delegated Pos PDAs are live on ER.
  const initialPositions: DecodedPos[] = [];
  for (const c of clientSetups) {
    const pos = await waitForErDelegation(erConnection, c.posPda, programId);
    initialPositions.push(pos);
  }
  console.log(`[setup] All ${config.clients} Pos accounts live on ER.`);

  // Verify session token visibility on ER (a single warmup move per client before timing starts).
  const erProgram = new Program(
    idl,
    new AnchorProvider(erConnection, new Wallet(payer), {
      commitment: config.commitment,
    }),
  );

  // Build runtime state and open one ER WebSocket connection per client.
  const clients: ClientRuntime[] = clientSetups.map((c, idx) => ({
    ...c,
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
    signatures: [],
    pendingByCoord: new Map(),
    pendingOrder: [],
    highestSelfTick: -1,
    highestPeerTickFrom: new Map(),
    firstObservedSlot: null,
    firstObservedAtMs: null,
    lastObservedSlot: null,
    lastObservedAtMs: null,
  }));

  // Warmup: send one move per client and confirm onchain to verify session keys work on ER.
  console.log("[warmup] Sending 1 warmup move per client to verify session auth on ER...");
  const warmupBh = await erConnection.getLatestBlockhash(config.commitment);
  for (const c of clients) {
    const signer = config.sessionMode === "session" ? c.sessionSigner : c.authority;
    const sessionTokenAccount = config.sessionMode === "session" ? c.sessionTokenPda : programId;
    const ix = await erProgram.methods
      .movePos(50, 50 + c.index)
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
    // Poll status until confirmed
    let ok = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      const {
        value: [status],
      } = await erConnection.getSignatureStatuses([sig]);
      if (status?.err) {
        throw new Error(`Warmup move failed for client ${c.index}: ${JSON.stringify(status.err)}`);
      }
      if (status?.confirmationStatus) {
        ok = true;
        break;
      }
      await sleep(50);
    }
    if (!ok) {
      throw new Error(`Warmup move timed out for client ${c.index} (${sig})`);
    }
    const postWarmup = await erConnection.getAccountInfo(c.posPda, config.commitment);
    if (!postWarmup) {
      throw new Error(`Pos account disappeared after warmup for client ${c.index}`);
    }
    c.initialSeq = decodePos(postWarmup.data).seq;
  }
  console.log("[warmup] Session key auth on ER verified for all clients.");

  // Latency collectors
  const selfEchoLatenciesMs: number[] = [];
  const peerEchoLatenciesMs: number[] = [];
  const perClientSelfLatenciesMs: number[][] = clients.map(() => []);
  const perClientPeerLatenciesMs: number[][] = clients.map(() => []);

  // Subscribe each client to EVERY client's Pos PDA via ER WebSocket.
  for (const observer of clients) {
    for (const target of clients) {
      const subId = observer.wsConn.onAccountChange(
        target.posPda,
        (accountInfo: AccountInfo<Buffer>) => {
          const recvMs = performance.now();
          if (accountInfo.data.length < 60) return;
          const pos = decodePos(accountInfo.data);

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
            if (!matched.selfEchoed && !matched.selfCoalesced) {
              matched.selfEchoed = true;
              selfEchoLatenciesMs.push(latency);
              perClientSelfLatenciesMs[target.index].push(latency);
            }
            if (matched.tick > target.highestSelfTick) {
              for (const older of target.pendingOrder) {
                if (older.tick >= matched.tick) break;
                if (!older.selfEchoed && !older.selfCoalesced) {
                  older.selfCoalesced = true;
                }
              }
              target.highestSelfTick = matched.tick;
            }
          } else {
            if (
              !matched.peerEchoedBy.has(observer.index) &&
              !matched.peerCoalescedBy.has(observer.index)
            ) {
              matched.peerEchoedBy.add(observer.index);
              peerEchoLatenciesMs.push(latency);
              perClientPeerLatenciesMs[observer.index].push(latency);
            }
            const prevHigh = observer.highestPeerTickFrom.get(target.index) ?? -1;
            if (matched.tick > prevHigh) {
              for (const older of target.pendingOrder) {
                if (older.tick >= matched.tick) break;
                if (
                  !older.peerEchoedBy.has(observer.index) &&
                  !older.peerCoalescedBy.has(observer.index)
                ) {
                  older.peerCoalescedBy.add(observer.index);
                }
              }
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
  const slotSubId = erConnection.onSlotChange((slotInfo) => {
    wsSlotUpdates++;
    if (wsFirstSlot === null) wsFirstSlot = slotInfo.slot;
    wsLastSlot = slotInfo.slot;
  });

  // Give WS subscriptions a moment to register before sending.
  await sleep(500);

  // Pre-build reusable blockhash refresher (every 2s).
  let latestBlockhash = await erConnection.getLatestBlockhash(config.commitment);
  const bhTimer = setInterval(() => {
    erConnection
      .getLatestBlockhash(config.commitment)
      .then((bh) => {
        latestBlockhash = bh;
      })
      .catch(() => {
        // Keep previous valid blockhash
      });
  }, 2_000);

  // Periodic ER slot sampler (every 1s).
  const slotSamples: Array<{ tMs: number; slot: number }> = [];
  const startWallMs = performance.now();
  const startSlot = await erConnection.getSlot(config.commitment);
  slotSamples.push({ tMs: startWallMs, slot: startSlot });

  const slotSampleTimer = setInterval(() => {
    erConnection
      .getSlot(config.commitment)
      .then((slot) => {
        slotSamples.push({ tMs: performance.now(), slot });
      })
      .catch(() => {
        // Ignore transient poll error
      });
  }, 1_000);

  // Pre-build instruction templates per client to keep tick loop overhead minimal.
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
    return erProgram.methods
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

  // Run all clients concurrently at exact 10 Hz cadence (staggered by intervalMs / N
  // to model real uncoordinated players rather than artificial thundering herd).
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
          selfEchoed: false,
          selfCoalesced: false,
          peerEchoedBy: new Set(),
          peerCoalescedBy: new Set(),
        };
        client.pendingByCoord.set(`${x},${y}`, pending);
        client.pendingOrder.push(pending);
        client.sentCount++;

        // Fire-and-forget matching Snatchers netcode (ARCHITECTURE §8: skipPreflight).
        erConnection
          .sendRawTransaction(rawTx, {
            skipPreflight: true,
            maxRetries: 0,
          })
          .then((sig) => {
            pending.signature = sig;
            client.signatures.push(sig);
          })
          .catch((err: unknown) => {
            client.sendErrors++;
            if (client.sendErrorSamples.length < 5) {
              client.sendErrorSamples.push(String(err));
            }
          });
      }
    }),
  );

  // Drain tail echoes for 3 seconds so final moves settle over WS.
  console.log("[bench] Waiting 3s for trailing WS echoes...");
  await sleep(3_000);

  clearInterval(bhTimer);
  clearInterval(slotSampleTimer);

  const endWallMs = performance.now();
  const endSlot = await erConnection.getSlot(config.commitment);
  slotSamples.push({ tMs: endWallMs, slot: endSlot });

  // Read final Pos account seq on ER to measure exact onchain applied count.
  for (const client of clients) {
    const info = await erConnection.getAccountInfo(client.posPda, config.commitment);
    if (info && info.data.length >= 60) {
      client.finalSeq = decodePos(info.data).seq;
    }
  }

  // Batch-check signature statuses in chunks of 200 to count onchain tx errors.
  let checkedSignatures = 0;
  let confirmedSignatures = 0;
  let onchainTxErrors = 0;
  const txErrorSamples: string[] = [];

  for (const client of clients) {
    for (let offset = 0; offset < client.signatures.length; offset += 200) {
      const chunk = client.signatures.slice(offset, offset + 200);
      try {
        const res = await erConnection.getSignatureStatuses(chunk, {
          searchTransactionHistory: true,
        });
        for (const st of res.value) {
          checkedSignatures++;
          if (st?.err) {
            onchainTxErrors++;
            if (txErrorSamples.length < 5) {
              txErrorSamples.push(JSON.stringify(st.err));
            }
          } else if (st?.confirmationStatus) {
            confirmedSignatures++;
          }
        }
      } catch {
        // Some ER builds limit history depth; finalSeq remains ground truth.
      }
    }
  }

  // Clean up WS subscriptions.
  try {
    await erConnection.removeSlotChangeListener(slotSubId);
  } catch {
    // Ignore teardown error
  }
  for (const client of clients) {
    for (const subId of client.subIds) {
      try {
        await client.wsConn.removeAccountChangeListener(subId);
      } catch {
        // Ignore teardown error
      }
    }
  }

  // Compute aggregate metrics.
  const totalSent = clients.reduce((acc, c) => acc + c.sentCount, 0);
  const totalSendErrors = clients.reduce((acc, c) => acc + c.sendErrors, 0);
  const totalApplied = clients.reduce((acc, c) => acc + Number(c.finalSeq - c.initialSeq), 0);
  const totalSelfEchoed = clients.reduce(
    (acc, c) => acc + c.pendingOrder.filter((m) => m.selfEchoed).length,
    0,
  );
  const totalSelfCoalesced = clients.reduce(
    (acc, c) => acc + c.pendingOrder.filter((m) => m.selfCoalesced).length,
    0,
  );
  const totalFailedOrDropped = Math.max(0, totalSent - totalApplied);
  const failureRatePct =
    totalSent > 0 ? Number(((totalFailedOrDropped / totalSent) * 100).toFixed(3)) : 0;

  // Slot rate calculations.
  const elapsedSec = (endWallMs - startWallMs) / 1000;
  const slotsElapsed = endSlot - startSlot;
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

  // Optional clean undelegation + reclaim of remaining L1 client SOL.
  let undelegatedCount = 0;
  if (config.undelegate) {
    console.log("[cleanup] Undelegating client Pos accounts back to L1...");
    const cleanupBh = await erConnection.getLatestBlockhash(config.commitment);
    for (const client of clients) {
      try {
        const signer = config.sessionMode === "session" ? client.sessionSigner : client.authority;
        const sessionTokenAccount =
          config.sessionMode === "session" ? client.sessionTokenPda : programId;
        const ix = await erProgram.methods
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
        await erConnection.sendRawTransaction(tx.serialize(), {
          skipPreflight: true,
        });
        undelegatedCount++;
      } catch (err) {
        console.warn(`[cleanup] Undelegate warning for client ${client.index}: ${String(err)}`);
      }
    }
    // Sweep unused SOL from ephemeral client authorities back to payer on L1.
    for (const client of clients) {
      try {
        const bal = await l1Connection.getBalance(client.authority.publicKey, "confirmed");
        const sweepable = bal - 5_000;
        if (sweepable > 0) {
          const sweepTx = new Transaction().add(
            SystemProgram.transfer({
              fromPubkey: client.authority.publicKey,
              toPubkey: payer.publicKey,
              lamports: sweepable,
            }),
          );
          await sendAndConfirmL1(l1Connection, sweepTx, client.authority.publicKey, [
            client.authority,
          ]);
        }
      } catch {
        // Best-effort sweep
      }
    }
  }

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
      wsSelfEchoedExact: totalSelfEchoed,
      wsSelfCoalesced: totalSelfCoalesced,
      wsSelfAccountedPct:
        totalSent > 0
          ? Number((((totalSelfEchoed + totalSelfCoalesced) / totalSent) * 100).toFixed(2))
          : 0,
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
      startSlot,
      endSlot,
      slotsElapsed,
      elapsedSec: Number(elapsedSec.toFixed(3)),
      slotsPerSec: Number(slotsPerSec.toFixed(2)),
      msPerSlot: Number(msPerSlot.toFixed(2)),
      perSecondSlotsPerSec: intervalRateStats,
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
    cleanup: {
      undelegatedClients: undelegatedCount,
    },
  };

  fs.mkdirSync(path.dirname(config.outPath), { recursive: true });
  fs.writeFileSync(config.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log("\n=== S-SP1 Benchmark Summary ===");
  console.log(`Env               : ${report.meta.environment.toUpperCase()}`);
  console.log(
    `Moves             : sent=${totalSent}, applied=${totalApplied}, sendErrors=${totalSendErrors}, failureRate=${failureRatePct}%`,
  );
  console.log(
    `WS delivery       : selfExact=${totalSelfEchoed}, selfCoalesced=${totalSelfCoalesced} (${report.moves.wsSelfAccountedPct}% accounted)`,
  );
  console.log(
    `Self send->echo   : p50=${selfEchoStats.p50} ms | p95=${selfEchoStats.p95} ms | p99=${selfEchoStats.p99} ms (min=${selfEchoStats.min}, max=${selfEchoStats.max}, n=${selfEchoStats.count})`,
  );
  console.log(
    `Peer send->echo   : p50=${peerEchoStats.p50} ms | p95=${peerEchoStats.p95} ms | p99=${peerEchoStats.p99} ms (min=${peerEchoStats.min}, max=${peerEchoStats.max}, n=${peerEchoStats.count})`,
  );
  console.log(
    `ER slot time      : ${report.erSlotTime.slotsPerSec} slots/s (${report.erSlotTime.msPerSlot} ms/slot; ${slotsElapsed} slots in ${report.erSlotTime.elapsedSec}s; Clock mean=${report.erSlotTime.onchainClockSlotsPerSecMean ?? "n/a"} slots/s)`,
  );
  console.log(`JSON written to   : ${config.outPath}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[bench] Fatal error:", err);
    process.exit(1);
  });
