import type { Connection } from "@solana/web3.js";
import { findCreatureAssetPda } from "sdk";
import { describe, expect, it, vi } from "vitest";
import { decodeAttributes } from "../assets/coreAsset";
import { assetBytes, key } from "../assets/testing";
import { creatureIdFromFile, creatureMetadata, siteOrigin } from "./creature";

const text = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, bytes.length, true);
  return [...length, ...bytes];
};

/** An asset as `cash_out` creates it: plugin header, then the Attributes plugin. */
function cashedOut(traits: Record<string, string>): Uint8Array {
  const entries = Object.entries(traits);
  return Uint8Array.from([
    ...assetBytes({ owner: key(1), collection: key(2) }),
    ...[3, 0, 0, 0, 0, 0, 0, 0, 0],
    ...[6, entries.length, 0, 0, 0],
    ...entries.flatMap(([name, value]) => [...text(name), ...text(value)]),
  ]);
}

const TRAITS = {
  Species: "Sprinkle Shark",
  Rarity: "Epic",
  Mutation: "Gold",
  "Creature ID": "47244640259",
  "Room ID": "11",
  "Times Stolen": "2",
  "Original Buyer": key(5).toBase58(),
};

describe("creature NFT metadata", () => {
  it("reads the traits the program wrote", () => {
    expect(Object.fromEntries(decodeAttributes(cashedOut(TRAITS)))).toEqual(TRAITS);
    expect(decodeAttributes(assetBytes({ owner: key(1), collection: key(2) })).size).toBe(0);
  });

  it("describes a cashed-out creature from its account alone", async () => {
    const getAccountInfo = vi.fn(async () => ({ data: cashedOut(TRAITS) }));
    const metadata = await creatureMetadata(
      { getAccountInfo } as unknown as Connection,
      47_244_640_259n,
      "https://snatchers.test",
    );
    expect(getAccountInfo).toHaveBeenCalledWith(
      findCreatureAssetPda(47_244_640_259n)[0],
      "confirmed",
    );
    expect(metadata).toMatchObject({
      name: "Gold Sprinkle Shark #47244640259",
      image: "https://snatchers.test/nft/images/sprinkle-shark-epic-gold.png",
      external_url: "https://snatchers.test",
    });
    expect(metadata!.attributes).toContainEqual({ trait_type: "Times Stolen", value: 2 });
    expect(metadata!.attributes).toContainEqual({ trait_type: "Room ID", value: "11" });
  });

  it("has nothing to say about a creature that was never cashed out", async () => {
    const connection = { getAccountInfo: async () => null } as unknown as Connection;
    await expect(creatureMetadata(connection, 1n, "https://snatchers.test")).resolves.toBeNull();
  });

  it("accepts only the file names the program writes", () => {
    expect(creatureIdFromFile("47244640259.json")).toBe(47_244_640_259n);
    for (const file of ["1.png", "x.json", "01.json", "99999999999999999999.json", ".json"]) {
      expect(creatureIdFromFile(file)).toBeNull();
    }
  });

  it("links to the public site, not to the server's own address", () => {
    const behindProxy = new Request("http://localhost:3000/nft/collection.json", {
      headers: { "x-forwarded-host": "snatchers.test", "x-forwarded-proto": "https" },
    });
    expect(siteOrigin(behindProxy, "")).toBe("https://snatchers.test");
    expect(siteOrigin(behindProxy, "https://play.snatchers.test/")).toBe(
      "https://play.snatchers.test",
    );
    expect(siteOrigin(new Request("http://localhost:3000/x"), undefined)).toBe(
      "http://localhost:3000",
    );
  });
});
