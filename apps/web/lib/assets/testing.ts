import { PublicKey } from "@solana/web3.js";

/** Test helpers. Not imported by any page. */

export function key(seed: number): PublicKey {
  return new PublicKey(Uint8Array.from({ length: 32 }, (_, index) => (index === 0 ? seed : 7)));
}

function text(value: string): number[] {
  const bytes = new TextEncoder().encode(value);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, bytes.length, true);
  return [...length, ...bytes];
}

/** Builds `BaseAssetV1` bytes by hand: collection authority and no seq. */
export function assetBytes(asset: {
  owner: PublicKey;
  collection: PublicKey;
  name?: string;
  uri?: string;
}): Uint8Array {
  return Uint8Array.from([
    1,
    ...asset.owner.toBytes(),
    2,
    ...asset.collection.toBytes(),
    ...text(asset.name ?? "Pebblehog"),
    ...text(asset.uri ?? "https://example.com/1.json"),
    0,
  ]);
}
