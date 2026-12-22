/**
 * Puts the creature a filmed guest cashed out up for sale on the live market:
 *
 *   node media/film/list.ts <state file> <mint transaction> <price in SOL>
 *
 * The market page needs a wallet extension, which the filming browser doesn't have.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  MPL_CORE_PROGRAM_ID,
  SnatchersClient,
  buildListIx,
  createKeypairSigner,
} from "../../packages/sdk/dist/index.js";
import { L1_RPC_URL, ER_RPC_URL } from "./chain.ts";

const { Keypair, PublicKey } = createRequire(
  new URL("../../packages/sdk/package.json", import.meta.url),
)("@solana/web3.js");
const [statePath, mint, price] = process.argv.slice(2);
if (!statePath || !mint || !price) throw new Error("Usage: list.ts <state file> <mint> <SOL>");
const { origins } = JSON.parse(readFileSync(statePath, "utf8"));
const stored = origins
  .flatMap((origin: { localStorage: { name: string; value: string }[] }) => origin.localStorage)
  .find(({ name }: { name: string }) => name === "snatchers:guest-burner");
const guest = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(stored.value)));

const client = new SnatchersClient({ l1RpcUrl: L1_RPC_URL, erRpcUrl: ER_RPC_URL });
const { l1 } = client.connections;
const transaction = await l1.getTransaction(mint, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
const keys = transaction!.transaction.message.staticAccountKeys;
const infos = await l1.getMultipleAccountsInfo(keys, "confirmed");
// AssetV1: a key byte of 1, the owner, then the kind and address of the update authority.
const index = infos.findIndex((info) => info?.owner.equals(MPL_CORE_PROGRAM_ID) && info.data[0] === 1);
if (index < 0) throw new Error("No asset in this transaction");
const signature = await client.sendAndConfirmL1(
  createKeypairSigner(guest),
  buildListIx({
    seller: guest.publicKey,
    collection: new PublicKey(infos[index]!.data.subarray(34, 66)),
    asset: keys[index]!,
    priceLamports: BigInt(Math.round(Number(price) * 1e9)),
  }),
);
console.log("asset", keys[index]!.toBase58(), "listed in", signature);
