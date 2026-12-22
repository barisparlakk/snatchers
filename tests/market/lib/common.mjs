// Shared by the scripts in this folder: packages, flags, keys, RPC and sending.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const ARTIFACTS_DIR = fileURLToPath(new URL("../.artifacts/", import.meta.url));
export const DEFAULT_RPC_URL = "https://rpc.magicblock.app/devnet";

const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const PUBLIC_GENESIS_HASHES = new Map([
  ["5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", "mainnet"],
  ["4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY", "testnet"],
]);

// The SDK's own copy, so nothing is installed for these scripts.
const sdkRequire = createRequire(resolve(REPO_ROOT, "packages/sdk/package.json"));
export const web3 = sdkRequire("@solana/web3.js");

export async function loadSdk() {
  try {
    return await import(pathToFileURL(resolve(REPO_ROOT, "packages/sdk/dist/index.js")).href);
  } catch (cause) {
    throw new Error("The SDK isn't built. Run `pnpm install && pnpm build` first.", { cause });
  }
}

/** Prints a failure without a stack and exits 1. */
export function runMain(main) {
  main().then(
    () => process.exit(0),
    (error) => {
      console.error(`\nFAILED: ${error instanceof Error ? error.message : String(error)}`);
      if (process.env.DEBUG) console.error(error);
      process.exit(1);
    },
  );
}

export function expandPath(path) {
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(path);
}

/** Turns 64 numbers into a keypair. No error may quote the input: it is a secret. */
export function keypairFromNumbers(numbers, label) {
  try {
    return web3.Keypair.fromSecretKey(Uint8Array.from(numbers));
  } catch {
    throw new Error(`${label} isn't a valid 64-byte secret key`);
  }
}

export function readJsonFile(path, label) {
  let text;
  try {
    text = readFileSync(expandPath(path), "utf8");
  } catch (error) {
    throw new Error(`Can't read ${label} at ${path} (${error.code ?? "unknown error"})`, {
      cause: error,
    });
  }
  try {
    return JSON.parse(text);
  } catch {
    // The parser's message quotes the file, which may hold a key.
    throw new Error(`${label} at ${path} isn't valid JSON`);
  }
}

export function readKeypair(path, label) {
  return keypairFromNumbers(readJsonFile(path, label), `${label} at ${path}`);
}

/** Writes a new file only this user can read. Never overwrites one. */
export function writeSecretFile(name, value) {
  mkdirSync(ARTIFACTS_DIR, { recursive: true, mode: 0o700 });
  const path = resolve(ARTIFACTS_DIR, name);
  writeFileSync(path, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
  return path;
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function sol(lamports) {
  const value = BigInt(lamports);
  const digits = (value < 0n ? -value : value).toString().padStart(10, "0");
  return `${value < 0n ? "-" : ""}${digits.slice(0, -9)}.${digits.slice(-9)} SOL`;
}

export function parseSol(text, label) {
  const match = /^(\d{1,9})(?:\.(\d{1,9}))?$/.exec(text);
  const lamports = match
    ? BigInt(match[1]) * 1_000_000_000n + BigInt((match[2] ?? "").padEnd(9, "0"))
    : 0n;
  if (lamports <= 0n) throw new Error(`${label} must be a positive SOL amount like 0.01`);
  return lamports;
}

/** The address without a query, which may carry an API key. */
export function displayUrl(url) {
  const { origin, pathname } = new URL(url);
  return origin + pathname;
}

/** Opens an RPC connection and refuses mainnet and testnet. */
export async function connect(rpcUrl) {
  const connection = new web3.Connection(rpcUrl, {
    commitment: "confirmed",
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }),
  });
  const genesis = await connection.getGenesisHash();
  const refused = PUBLIC_GENESIS_HASHES.get(genesis);
  if (refused) throw new Error(`${displayUrl(rpcUrl)} serves ${refused}. This is for devnet only.`);
  return {
    connection,
    genesis,
    cluster: genesis === DEVNET_GENESIS_HASH ? "devnet" : "localnet",
  };
}

/** Polls instead of a WebSocket, which this RPC may not offer. Returns null on expiry. */
export async function waitForSignature(connection, signature, lastValidBlockHeight) {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) return status;
    if (status && status.confirmationStatus !== "processed") return status;
    if (!status && (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
      // It may have landed between the two reads.
      const last = await connection.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      });
      return last.value[0];
    }
    await sleep(700);
  }
}

/** Simulates, signs, sends once and waits. The first signer pays. */
export async function sendTransaction(connection, label, instructions, signers) {
  const latest = await connection.getLatestBlockhash("confirmed");
  const transaction = new web3.Transaction({ feePayer: signers[0].publicKey, ...latest });
  transaction.add(...instructions);
  transaction.sign(...signers);

  const simulated = await connection.simulateTransaction(
    new web3.VersionedTransaction(transaction.compileMessage()),
    { sigVerify: false, commitment: "confirmed" },
  );
  if (simulated.value.err) {
    const logs = (simulated.value.logs ?? []).slice(-8).join("\n  ");
    throw new Error(
      `${label} would fail: ${JSON.stringify(simulated.value.err)}, nothing sent\n  ${logs}`,
    );
  }

  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    preflightCommitment: "confirmed",
    maxRetries: 10,
  });
  const status = await waitForSignature(connection, signature, latest.lastValidBlockHeight);
  if (!status) throw new Error(`${label} expired without landing (${signature})`);
  if (status.err) throw new Error(`${label} failed: ${JSON.stringify(status.err)} (${signature})`);
  return signature;
}

/** Repeats a read until it holds. RPC nodes can lag a moment behind a confirmed transaction. */
export async function eventually(label, read, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await sleep(1_000);
  }
}
