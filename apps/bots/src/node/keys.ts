import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { buildAddBotAuthorityIx, createKeypairSigner, findBotAuthorityPda, SnatchersClient } from "sdk";
import { MAX_PLAYERS } from "shared";

const TOP_UP_LAMPORTS = 50_000_000;

function readSecret(value: unknown): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(value as number[]));
}

/** Loads the bot wallets, creating the file on first use. It lives outside the repo. */
export function loadBotKeys(): Keypair[] {
  const path =
    process.env.BOT_KEYS_FILE ?? resolve(homedir(), ".config/snatchers/bots.json");
  if (existsSync(path)) {
    return (JSON.parse(readFileSync(path, "utf8")) as unknown[]).map(readSecret);
  }
  const keys = Array.from({ length: MAX_PLAYERS - 1 }, () => Keypair.generate());
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(keys.map((key) => [...key.secretKey])), { mode: 0o600 });
  chmodSync(path, 0o600);
  return keys;
}

/** Whitelists every bot wallet and tops it up from the admin wallet. */
export async function setUpBotKeys(client: SnatchersClient, keys: readonly Keypair[]) {
  const path =
    process.env.SNATCHERS_ADMIN_WALLET ?? resolve(homedir(), ".config/solana/id.json");
  const admin = readSecret(JSON.parse(readFileSync(path, "utf8")));
  for (const { publicKey } of keys) {
    const [record, balance] = await client.connections.withL1Fallback((connection) =>
      Promise.all([
        connection.getAccountInfo(findBotAuthorityPda(publicKey)[0]),
        connection.getBalance(publicKey),
      ]),
    );
    const instructions = [];
    if (!record) {
      instructions.push(
        buildAddBotAuthorityIx({ admin: admin.publicKey, authority: publicKey }),
      );
    }
    if (balance < TOP_UP_LAMPORTS / 2) {
      instructions.push(
        SystemProgram.transfer({
          fromPubkey: admin.publicKey,
          toPubkey: publicKey,
          lamports: TOP_UP_LAMPORTS - balance,
        }),
      );
    }
    if (instructions.length > 0) {
      await client.sendAndConfirmL1(createKeypairSigner(admin), instructions);
    }
  }
}
