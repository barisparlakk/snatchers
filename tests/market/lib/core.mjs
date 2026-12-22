// The two Metaplex Core instructions the local test needs, written out so no package is added.
import { web3 } from "./common.mjs";

const { PublicKey, SystemProgram, TransactionInstruction } = web3;

export const CORE_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
const CREATE_V2 = 20;
const CREATE_COLLECTION_V2 = 21;
const ACCOUNT_STATE = 0;
const ATTRIBUTES_PLUGIN = 6;
const NONE = Buffer.from([0]);

const u32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};
const text = (value) => Buffer.concat([u32(Buffer.byteLength(value)), Buffer.from(value)]);
const meta = (pubkey, flags = "") => ({
  pubkey,
  isSigner: flags.includes("s"),
  isWritable: flags.includes("w"),
});
/** Core reads its own address as "account not given". */
const ABSENT = meta(CORE_ID);

export function createCollectionIx({ collection, authority, payer, name, uri }) {
  return new TransactionInstruction({
    programId: CORE_ID,
    keys: [
      meta(collection, "sw"),
      meta(authority),
      meta(payer, "sw"),
      meta(SystemProgram.programId),
    ],
    data: Buffer.concat([Buffer.from([CREATE_COLLECTION_V2]), text(name), text(uri), NONE, NONE]),
  });
}

/** Creates an asset with an Attributes plugin, like the game's `cash_out` does. */
export function createAssetIx({ asset, collection, authority, payer, owner, name, uri, traits }) {
  const attributes = Object.entries(traits).flatMap(([key, value]) => [text(key), text(value)]);
  return new TransactionInstruction({
    programId: CORE_ID,
    keys: [
      meta(asset, "sw"),
      meta(collection, "w"),
      meta(authority, "s"),
      meta(payer, "sw"),
      meta(owner),
      ABSENT,
      meta(SystemProgram.programId),
      ABSENT,
    ],
    data: Buffer.concat([
      Buffer.from([CREATE_V2, ACCOUNT_STATE]),
      text(name),
      text(uri),
      Buffer.from([1]),
      u32(1),
      Buffer.from([ATTRIBUTES_PLUGIN]),
      u32(Object.keys(traits).length),
      ...attributes,
      NONE,
      NONE,
    ]),
  });
}
