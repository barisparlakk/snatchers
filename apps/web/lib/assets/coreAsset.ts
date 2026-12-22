import { PublicKey } from "@solana/web3.js";

/**
 * Bounds-checked decoder for the fixed part of a Metaplex Core `AssetV1` account
 * (`BaseAssetV1` in mpl-core 0.12), and for the Attributes plugin that `cash_out` puts after it.
 *
 * Layout: key u8, owner [32], update authority (u8 tag, then [32] unless None),
 * name string, uri string, seq Option<u64>. Integers are little endian.
 */

const CORE_KEY_ASSET_V1 = 1;
const CORE_KEY_PLUGIN_HEADER = 3;
const PLUGIN_ATTRIBUTES = 6;
const MAX_ATTRIBUTES = 32;
const PUBKEY_BYTES = 32;
const MAX_NAME_BYTES = 1024;
const MAX_URI_BYTES = 4096;

/** Byte offsets for RPC `memcmp` filters. */
export const ASSET_KEY_OFFSET = 0;
export const ASSET_OWNER_OFFSET = 1;
export const ASSET_AUTHORITY_KIND_OFFSET = 33;
/** Only valid when the update authority kind is not `None`. */
export const ASSET_AUTHORITY_ADDRESS_OFFSET = 34;

/** Base58 of the single byte 1 (`Key::AssetV1`). */
export const ASSET_V1_KEY_B58 = "2";
/** Base58 of the single byte 2 (`UpdateAuthority::Collection`). */
export const COLLECTION_AUTHORITY_B58 = "3";

export type UpdateAuthority =
  | { readonly kind: "none" }
  | { readonly kind: "address"; readonly address: PublicKey }
  | { readonly kind: "collection"; readonly address: PublicKey };

export interface CoreAsset {
  readonly owner: PublicKey;
  readonly updateAuthority: UpdateAuthority;
  readonly name: string;
  readonly uri: string;
  readonly seq: bigint | null;
}

export type AssetDecodeErrorCode = "truncated" | "wrong-key" | "bad-tag" | "too-long" | "bad-text";

export class AssetDecodeError extends Error {
  constructor(
    readonly code: AssetDecodeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AssetDecodeError";
  }
}

class Reader {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private take(length: number, field: string): number {
    const start = this.offset;
    if (start + length > this.data.length) {
      throw new AssetDecodeError("truncated", `Asset account ends inside ${field}`);
    }
    this.offset = start + length;
    return start;
  }

  u8(field: string): number {
    return this.view.getUint8(this.take(1, field));
  }

  u32(field: string): number {
    return this.view.getUint32(this.take(4, field), true);
  }

  get isAtEnd(): boolean {
    return this.offset >= this.data.length;
  }

  u64(field: string): bigint {
    return this.view.getBigUint64(this.take(8, field), true);
  }

  pubkey(field: string): PublicKey {
    const start = this.take(PUBKEY_BYTES, field);
    return new PublicKey(this.data.slice(start, start + PUBKEY_BYTES));
  }

  text(field: string, maxBytes: number): string {
    const length = this.u32(field);
    if (length > maxBytes) {
      throw new AssetDecodeError("too-long", `Asset ${field} is ${length} bytes`);
    }
    const start = this.take(length, field);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(
        this.data.subarray(start, start + length),
      );
    } catch {
      throw new AssetDecodeError("bad-text", `Asset ${field} is not valid UTF-8`);
    }
  }
}

function readUpdateAuthority(reader: Reader): UpdateAuthority {
  const tag = reader.u8("update authority");
  switch (tag) {
    case 0:
      return { kind: "none" };
    case 1:
      return { kind: "address", address: reader.pubkey("update authority") };
    case 2:
      return { kind: "collection", address: reader.pubkey("update authority") };
    default:
      throw new AssetDecodeError("bad-tag", `Unknown update authority kind ${tag}`);
  }
}

/** Decodes a Core `AssetV1` account, or throws `AssetDecodeError`. */
export function decodeCoreAsset(data: Uint8Array): CoreAsset {
  return readAsset(new Reader(data));
}

/**
 * The onchain traits of a cashed-out creature. `cash_out` creates the asset with the Attributes
 * plugin as its first plugin, so it follows the plugin header. Empty for any other asset.
 */
export function decodeAttributes(data: Uint8Array): ReadonlyMap<string, string> {
  const reader = new Reader(data);
  readAsset(reader);
  const traits = new Map<string, string>();
  if (reader.isAtEnd || reader.u8("plugin header") !== CORE_KEY_PLUGIN_HEADER) return traits;
  reader.u64("plugin registry offset");
  if (reader.u8("plugin kind") !== PLUGIN_ATTRIBUTES) return traits;
  const count = reader.u32("attribute count");
  if (count > MAX_ATTRIBUTES) throw new AssetDecodeError("too-long", `${count} attributes`);
  for (let index = 0; index < count; index++) {
    traits.set(reader.text("trait", MAX_NAME_BYTES), reader.text("trait value", MAX_NAME_BYTES));
  }
  return traits;
}

function readAsset(reader: Reader): CoreAsset {
  const key = reader.u8("key");
  if (key !== CORE_KEY_ASSET_V1) {
    throw new AssetDecodeError("wrong-key", `Expected an AssetV1 account, got key ${key}`);
  }

  const owner = reader.pubkey("owner");
  const updateAuthority = readUpdateAuthority(reader);
  const name = reader.text("name", MAX_NAME_BYTES);
  const uri = reader.text("uri", MAX_URI_BYTES);

  const seqTag = reader.u8("seq");
  if (seqTag > 1) throw new AssetDecodeError("bad-tag", `Unknown seq option tag ${seqTag}`);
  const seq = seqTag === 1 ? reader.u64("seq") : null;

  return { owner, updateAuthority, name, uri, seq };
}

export function isInCollection(asset: CoreAsset, collection: PublicKey): boolean {
  return (
    asset.updateAuthority.kind === "collection" && asset.updateAuthority.address.equals(collection)
  );
}
