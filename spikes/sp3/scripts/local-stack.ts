import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram } from "@solana/web3.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_ROOT = path.resolve(__dirname, "..");
const ANCHOR_DIR = path.join(SPIKE_ROOT, ".anchor");
const CRANKER_KEYPAIR_PATH = path.join(ANCHOR_DIR, "cranker-keypair.json");
const CRANKER_ACCOUNT_PATH = path.join(ANCHOR_DIR, "cranker-account.json");

function main(): void {
  fs.mkdirSync(ANCHOR_DIR, { recursive: true });

  // Generate a dedicated local cranker keypair (never committed; .anchor/ is gitignored).
  let cranker: Keypair;
  if (fs.existsSync(CRANKER_KEYPAIR_PATH)) {
    const raw = JSON.parse(fs.readFileSync(CRANKER_KEYPAIR_PATH, "utf8")) as number[];
    cranker = Keypair.fromSecretKey(Uint8Array.from(raw));
  } else {
    cranker = Keypair.generate();
    fs.writeFileSync(CRANKER_KEYPAIR_PATH, JSON.stringify(Array.from(cranker.secretKey)));
  }

  // Pre-fund the cranker on local L1 so hydra-cranker can delegate itself at startup.
  const accountDump = {
    pubkey: cranker.publicKey.toBase58(),
    account: {
      lamports: 10 * LAMPORTS_PER_SOL,
      data: ["", "base64"],
      owner: SystemProgram.programId.toBase58(),
      executable: false,
      rentEpoch: 0,
      space: 0,
    },
  };
  fs.writeFileSync(CRANKER_ACCOUNT_PATH, JSON.stringify(accountDump, null, 2));

  const basePort = process.env.MB_STACK_BASE_PORT ?? "8899";
  const mbStackBin = path.join(SPIKE_ROOT, "node_modules", ".bin", "mb-stack");
  const rawArgs = process.argv.slice(2);
  const extraArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  // Run mb-stack from a native Linux temp directory (e.g. /tmp/sp3-mb-stack) so both
  // `test-ledger/` (`admin.rpc` Unix socket) and `magicblock-test-storage/` (RocksDB)
  // avoid WSL /mnt/c 9p filesystem limitations.
  const runtimeDir = path.join(os.tmpdir(), "sp3-mb-stack");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const args = [
    "--cranker",
    "--account",
    cranker.publicKey.toBase58(),
    CRANKER_ACCOUNT_PATH,
    ...extraArgs,
  ];

  console.log(
    `[sp3-stack] Starting mb-stack --cranker (cranker=${cranker.publicKey.toBase58()}, base=http://127.0.0.1:${basePort}, dir=${runtimeDir})`,
  );

  const child = spawn(mbStackBin, args, {
    cwd: runtimeDir,
    stdio: "inherit",
    env: {
      ...process.env,
      MB_STACK_CRANKER_KEYPAIR: CRANKER_KEYPAIR_PATH,
      HYDRA_CRANKER_BASE_RPC_URL: `http://127.0.0.1:${basePort}`,
    },
  });

  const forwardSignal = (sig: NodeJS.Signals) => {
    if (!child.killed) {
      child.kill(sig);
    }
  };
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 1);
    }
  });
}

main();
