import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { AssetDecodeError, decodeCoreAsset, isInCollection } from "./coreAsset";
import { assetBytes, key } from "./testing";

const OWNER = key(1);
const COLLECTION = key(2);

function errorCode(data: Uint8Array): string {
  try {
    decodeCoreAsset(data);
  } catch (err) {
    if (err instanceof AssetDecodeError) return err.code;
    throw err;
  }
  return "decoded";
}

describe("decodeCoreAsset", () => {
  it("decodes an asset in a collection and ignores plugin data after it", () => {
    const base = assetBytes({ owner: OWNER, collection: COLLECTION, name: "Frogsworth é" });
    const asset = decodeCoreAsset(Uint8Array.from([...base, 3, 9, 9, 9]));
    expect(asset.owner.equals(OWNER)).toBe(true);
    expect(asset.name).toBe("Frogsworth é");
    expect(asset.uri).toBe("https://example.com/1.json");
    expect(asset.seq).toBeNull();
    expect(isInCollection(asset, COLLECTION)).toBe(true);
  });

  it("reads seq as a little endian u64", () => {
    const base = assetBytes({ owner: OWNER, collection: COLLECTION });
    const withSeq = Uint8Array.from([...base.slice(0, -1), 1, 1, 0, 0, 0, 0, 0, 0, 0x80]);
    expect(decodeCoreAsset(withSeq).seq).toBe((1n << 63n) + 1n);
  });

  it("decodes from a view that starts inside a larger buffer", () => {
    const base = assetBytes({ owner: OWNER, collection: COLLECTION });
    const padded = Uint8Array.from([7, 7, 7, ...base]);
    expect(decodeCoreAsset(padded.subarray(3)).owner.equals(OWNER)).toBe(true);
  });

  it("rejects every truncated prefix", () => {
    const base = assetBytes({ owner: OWNER, collection: COLLECTION });
    for (let length = 0; length < base.length; length += 1) {
      expect(errorCode(base.slice(0, length))).toBe("truncated");
    }
  });

  it("rejects other account types, unknown tags, huge lengths and broken text", () => {
    const base = assetBytes({ owner: OWNER, collection: COLLECTION });
    const patch = (offset: number, ...bytes: number[]) => {
      const copy = base.slice();
      copy.set(bytes, offset);
      return copy;
    };
    expect(errorCode(patch(0, 5))).toBe("wrong-key");
    expect(errorCode(patch(33, 9))).toBe("bad-tag");
    expect(errorCode(patch(base.length - 1, 2))).toBe("bad-tag");
    expect(errorCode(patch(66, 0xff, 0xff, 0xff, 0xff))).toBe("too-long");
    expect(errorCode(patch(70, 0xff))).toBe("bad-text");
  });

  it("tells a collection apart from another collection, a plain address and no authority", () => {
    const other = decodeCoreAsset(assetBytes({ owner: OWNER, collection: key(3) }));
    expect(isInCollection(other, COLLECTION)).toBe(false);

    const asAddress = assetBytes({ owner: OWNER, collection: COLLECTION });
    asAddress[33] = 1;
    expect(isInCollection(decodeCoreAsset(asAddress), COLLECTION)).toBe(false);

    const base = assetBytes({ owner: OWNER, collection: COLLECTION });
    const none = Uint8Array.from([...base.slice(0, 33), 0, ...base.slice(66)]);
    expect(decodeCoreAsset(none).updateAuthority).toEqual({ kind: "none" });
    expect(isInCollection(decodeCoreAsset(none), PublicKey.default)).toBe(false);
  });
});
