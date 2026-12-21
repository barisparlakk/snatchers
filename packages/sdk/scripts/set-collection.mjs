// Creates the creature NFT collection on devnet, or changes where its metadata is hosted.
// Creatures cashed out later use `<base>/creatures/<id>.json`. Existing NFTs keep their URI.
//
//   pnpm -F sdk build && node packages/sdk/scripts/set-collection.mjs https://host/nft/collection.json
//
// SNATCHERS_ADMIN_WALLET names the keypair of `Config.admin` (default ~/.config/solana/id.json).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { Keypair } from "@solana/web3.js";
import {
  SnatchersClient,
  buildSetCollectionIx,
  createKeypairSigner,
  findCollectionPda,
} from "../dist/index.js";

const uri = process.argv[2];
if (!uri) throw new Error("Pass the collection URI: https://.../collection.json");
const path = process.env.SNATCHERS_ADMIN_WALLET ?? resolve(homedir(), ".config/solana/id.json");
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
const client = new SnatchersClient({
  l1RpcUrl: process.env.SNATCHERS_L1_RPC ?? "https://api.devnet.solana.com",
});
const signature = await client.sendAndConfirmL1(
  createKeypairSigner(admin),
  buildSetCollectionIx({ admin: admin.publicKey, uri }),
);
console.log("collection", findCollectionPda()[0].toBase58());
console.log("transaction", signature);
process.exit(0);
