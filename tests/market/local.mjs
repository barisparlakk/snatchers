// Proves deploy.mjs and two-wallets.mjs on a throwaway local validator with the real Metaplex Core
// program. The game's Config is written as an account and the NFT is minted by Core directly,
// because a cash-out needs a finished round. Nothing here touches devnet.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  connect,
  eventually,
  expandPath,
  loadSdk,
  readKeypair,
  REPO_ROOT,
  runMain,
  sendTransaction,
  sleep,
  web3,
} from "./lib/common.mjs";
import { CORE_ID, createAssetIx, createCollectionIx } from "./lib/core.mjs";
import { deploy, savedBuffers } from "./lib/loader.mjs";

const { Keypair, PublicKey } = web3;
const HERE = fileURLToPath(new URL(".", import.meta.url));
const CORE_SO = resolve(REPO_ROOT, "programs/snatchers-market/tests/fixtures/mpl_core.so");
const step = (text) => console.log(`\n=== ${text}`);

async function configAccount(sdk, admin, collection) {
  const { BN } = await import(resolve(REPO_ROOT, "packages/sdk/dist/anchor.js"));
  const data = await sdk.getSnatchersCoder().accounts.encode("config", {
    admin,
    treasury: admin,
    coreCollection: collection,
    nextRoomId: new BN(1),
    nextCreatureId: new BN(1),
  });
  const [address] = sdk.findMarketConfigPda();
  return {
    pubkey: address.toBase58(),
    account: {
      lamports: 10_000_000,
      data: [data.toString("base64"), "base64"],
      owner: sdk.SNATCHERS_PROGRAM_ID.toBase58(),
      executable: false,
      rentEpoch: 0,
      space: data.length,
    },
  };
}

/** Buyer keys of this run. They are worthless once the validator is gone. */
const buyerFiles = new Set();

/** Runs a script of this folder. With `stopAt` it is killed once that text is printed. */
async function run(script, args, { stopAt } = {}) {
  const child = spawn(process.execPath, [resolve(HERE, script), ...args], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  let stopped = false;
  child.stdout.setEncoding("utf8").on("data", (text) => {
    output += text;
    process.stdout.write(text);
    if (stopAt && !stopped && output.includes(stopAt)) {
      stopped = true;
      child.kill("SIGKILL");
    }
  });
  const [code] = await once(child, "close");
  for (const [, path] of output.matchAll(/key kept in (.+)/g)) buyerFiles.add(path);
  if (stopAt ? !stopped : code !== 0) throw new Error(`${script} ended with ${code}`);
  return output;
}

runMain(async () => {
  const { values: flags } = parseArgs({
    options: {
      so: { type: "string" },
      from: { type: "string" },
      program: { type: "string" },
      validator: { type: "string", default: "solana-test-validator" },
      port: { type: "string", default: "8899" },
      keep: { type: "boolean", default: false },
    },
  });
  if (!flags.so || !flags.program) {
    throw new Error(
      "node tests/market/local.mjs --so <file> --program <keypair> " +
        "[--from <file>] [--validator <file>] [--keep]",
    );
  }
  const sdk = await loadSdk();
  const program = readKeypair(flags.program, "Program");
  const wallet = Keypair.generate();
  const collection = Keypair.generate();
  const asset = Keypair.generate();
  const seller = Keypair.generate();

  const folder = mkdtempSync(resolve(tmpdir(), "snatchers-market-"));
  const file = (name, value) => {
    const path = resolve(folder, name);
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    return path;
  };
  const config = await configAccount(sdk, wallet.publicKey, collection.publicKey);
  const walletFile = file("wallet-keypair.json", [...wallet.secretKey]);
  const sellerFile = file("cashout.json", {
    asset: asset.publicKey.toBase58(),
    owner: seller.publicKey.toBase58(),
    burnerSecretKey: [...seller.secretKey],
  });

  const port = Number(flags.port);
  const rpc = `http://127.0.0.1:${port}`;
  const validator = spawn(
    flags.validator.includes("/") ? expandPath(flags.validator) : flags.validator,
    [
      ...["--ledger", resolve(folder, "ledger"), "--reset", "--quiet"],
      ...["--bind-address", "127.0.0.1", "--rpc-port", `${port}`],
      ...["--faucet-port", `${port + 1001}`],
      ...["--mint", wallet.publicKey.toBase58()],
      ...["--bpf-program", CORE_ID.toBase58(), CORE_SO],
      ...["--account", config.pubkey, file("config.json", config)],
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  let spawnError = null;
  validator.on("error", (error) => (spawnError = error));

  try {
    const { connection, genesis } = await eventually(
      "the validator didn't start",
      async () => {
        if (spawnError) throw new Error(`Can't start the validator (${spawnError.code})`);
        if (validator.exitCode !== null) throw new Error("The validator stopped");
        const open = await connect(rpc).catch(() => null);
        return open && (await open.connection.getSlot().catch(() => 0)) > 2 ? open : null;
      },
      60_000,
    );
    console.log(`Validator ${(await connection.getVersion())["solana-core"]} on ${rpc}`);

    const deployFlags = ["--rpc", rpc, "--so", flags.so, "--program", flags.program];
    deployFlags.push("--payer", walletFile);

    step("Dry run");
    await run("deploy.mjs", deployFlags);
    step("Deploy, killed after 50 chunks");
    await run("deploy.mjs", [...deployFlags, "--send"], { stopAt: "sent 50 of" });
    await sleep(2_000);
    step("The same command continues");
    const resumed = await run("deploy.mjs", [...deployFlags, "--send"]);
    if (!resumed.includes("Continuing buffer")) throw new Error("It didn't use the old buffer");
    step("The same command again does nothing");
    const again = await run("deploy.mjs", [...deployFlags, "--send"]);
    if (!again.includes("Nothing to do")) throw new Error("It deployed twice");

    const withFirstLetter = (letter) => {
      const so = readFileSync(expandPath(flags.so));
      so.write(letter, so.indexOf("Listing price must be"));
      return so;
    };
    step(`Upgrade to ${flags.from ?? "a build with one changed message"}, then back`);
    const other = flags.from ? readFileSync(expandPath(flags.from)) : withFirstLetter("l");
    const upgraded = await deploy({
      ...{ connection, genesis, so: other, program, payer: wallet, authority: wallet },
      log: console.log,
    });
    if (upgraded.action !== "upgrade") throw new Error("Expected an upgrade");
    const back = await run("deploy.mjs", [...deployFlags, "--send"]);
    if (!back.includes("Done (upgrade)")) throw new Error("Expected an upgrade back");

    step("Leftover buffer is closed");
    await deploy({
      ...{ connection, genesis, so: withFirstLetter("X"), program, payer: wallet, authority: wallet },
      log: (text) => {
        if (text.startsWith("  sent")) throw new Error("stop");
      },
    }).catch((error) => {
      if (error.message !== "stop") throw error;
    });
    await run("deploy.mjs", ["--rpc", rpc, "--payer", walletFile, "--close-buffers", "--send"]);
    if ((await savedBuffers(connection, genesis)).length > 0) throw new Error("A buffer is left");

    step("Mint a creature");
    await sendTransaction(
      connection,
      "Creating the collection",
      [
        createCollectionIx({
          collection: collection.publicKey,
          authority: wallet.publicKey,
          payer: wallet.publicKey,
          name: "Snatchers Creatures",
          uri: "https://snatchers.example/nft/collection.json",
        }),
      ],
      [wallet, collection],
    );
    await sendTransaction(
      connection,
      "Minting the creature",
      [
        createAssetIx({
          asset: asset.publicKey,
          collection: collection.publicKey,
          authority: wallet.publicKey,
          payer: wallet.publicKey,
          owner: seller.publicKey,
          name: "Gold Toastrat #1",
          uri: "https://snatchers.example/nft/creatures/1.json",
          traits: { Species: "Toastrat", Rarity: "Common", Mutation: "Gold", "Creature ID": "1" },
        }),
      ],
      [wallet, asset],
    );
    console.log(`asset ${asset.publicKey.toBase58()}`);

    step("Two wallets");
    const flow = ["--rpc", rpc, "--seller", sellerFile, "--funder", walletFile];
    await run("two-wallets.mjs", flow);
    const first = await run("two-wallets.mjs", [...flow, "--send"]);
    step("The buyer sells it on, starting from a listing an earlier run left behind");
    const buyerFile = first.trim().split("\n").at(-1);
    const resale = ["--rpc", rpc, "--seller", buyerFile, "--funder", walletFile, "--send"];
    await run("two-wallets.mjs", resale, { stopAt: "on the market for" });
    await run("two-wallets.mjs", resale);

    console.log("\nPASSED: deploy, resume, upgrade, buffer cleanup and the two-wallet flow.");
    if (flags.keep) {
      console.log(`\nStill running: ${rpc}, collection ${new PublicKey(collection.publicKey)}`);
      console.log(`Wallet ${walletFile}\nCtrl-C stops it.`);
      await once(process, "SIGINT");
    }
  } finally {
    validator.kill("SIGTERM");
    if (validator.exitCode === null && !spawnError) await once(validator, "close");
    rmSync(folder, { recursive: true, force: true });
    for (const path of buyerFiles) rmSync(path, { force: true });
  }
});
