import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_VARIANTS,
  CARD_SIZE,
  IMAGE_CACHE_CONTROL,
  IMAGE_CONTENT_TYPE,
  JSON_CONTENT_TYPE,
  LocalStorage,
  MAX_IMAGE_BYTES,
  MAX_U64,
  METADATA_CACHE_CONTROL,
  PNG_SIGNATURE,
  SupabaseStorage,
  VARIANT_COUNT,
  buildCreatureMetadata,
  creatureMetadataPath,
  creatureMetadataUri,
  decodePng,
  enumerateVariants,
  parseCliArgs,
  parseU64,
  parseVariantKey,
  readPngHeader,
  renderVariantPng,
  resolveMetadataBaseUrl,
  serializeCreatureMetadata,
  toSupabaseCacheControlSeconds,
  variantFor,
  variantImagePath,
  variantImageUri,
  type SupabaseStorageClientLike,
  type SupabaseStorageUploadOptions,
} from "./index.ts";

function sha256(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("variants", () => {
  it("enumerates all 192 unique keys (12 species x 4 rarities x 4 mutations)", () => {
    const variants = enumerateVariants();
    expect(variants).toHaveLength(192);
    expect(VARIANT_COUNT).toBe(192);
    expect(ALL_VARIANTS).toHaveLength(192);

    const keys = new Set(variants.map((v) => v.key));
    expect(keys.size).toBe(192);

    // Spot check multi-word species slug
    expect(keys.has("sprinkle-shark-legendary-rainbow")).toBe(true);
    expect(keys.has("pebblehog-common-none")).toBe(true);
    expect(keys.has("quackazoid-epic-diamond")).toBe(true);
  });

  it("round-trips every variant key through parseVariantKey and variantFor", () => {
    for (const variant of enumerateVariants()) {
      const parsed = parseVariantKey(variant.key);
      expect(parsed).toEqual(variant);

      const byIds = variantFor({
        speciesId: variant.speciesId,
        rarityId: variant.rarityId,
        mutationId: variant.mutationId,
      });
      expect(byIds).toBe(variant);
    }
  });

  it("throws on invalid speciesId, rarityId, or mutationId", () => {
    expect(() => variantFor({ speciesId: -1, rarityId: 0, mutationId: 0 })).toThrow(RangeError);
    expect(() => variantFor({ speciesId: 12, rarityId: 0, mutationId: 0 })).toThrow(RangeError);
    expect(() => variantFor({ speciesId: 1.5, rarityId: 0, mutationId: 0 })).toThrow(RangeError);
    expect(() => variantFor({ speciesId: Number.NaN, rarityId: 0, mutationId: 0 })).toThrow(
      RangeError,
    );
    expect(() => variantFor({ speciesId: 0, rarityId: -1, mutationId: 0 })).toThrow(RangeError);
    expect(() => variantFor({ speciesId: 0, rarityId: 4, mutationId: 0 })).toThrow(RangeError);
    expect(() => variantFor({ speciesId: 0, rarityId: 0, mutationId: -1 })).toThrow(RangeError);
    expect(() => variantFor({ speciesId: 0, rarityId: 0, mutationId: 4 })).toThrow(RangeError);
    expect(() =>
      variantFor({ speciesId: 0, rarityId: 0, mutationId: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
  });

  it("throws on malformed or unknown variant keys", () => {
    expect(() => parseVariantKey("")).toThrow();
    expect(() => parseVariantKey("pebblehog-common")).toThrow();
    expect(() => parseVariantKey("Pebblehog-common-none")).toThrow();
    expect(() => parseVariantKey(" pebblehog-common-none ")).toThrow();
    expect(() => parseVariantKey("sprinkle_shark-common-none")).toThrow();
    expect(() => parseVariantKey("dragon-common-none")).toThrow();
    expect(() => parseVariantKey("pebblehog-mythic-none")).toThrow();
    expect(() => parseVariantKey("pebblehog-common-holographic")).toThrow();
  });
});

describe("renderVariantPng", () => {
  const sampleKeys = [
    "pebblehog-common-none",
    "sprinkle-shark-epic-diamond",
    "quackazoid-legendary-rainbow",
  ] as const;

  it("produces byte-identical deterministic PNG hashes for 3 variants", () => {
    for (const key of sampleKeys) {
      const variant = parseVariantKey(key);
      const first = renderVariantPng(variant);
      const second = renderVariantPng(variant);

      expect(sha256(first)).toBe(sha256(second));
      expect(first.equals(second)).toBe(true);
    }
  });

  it("produces valid 1024x1024 8-bit RGBA PNG headers and stays under 400 KB", () => {
    for (const key of sampleKeys) {
      const png = renderVariantPng(parseVariantKey(key));

      expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
      const header = readPngHeader(png);
      expect(header).toEqual({
        width: CARD_SIZE,
        height: CARD_SIZE,
        bitDepth: 8,
        colorType: 6,
        interlace: 0,
      });
      expect(png.byteLength).toBeGreaterThan(1024);
      expect(png.byteLength).toBeLessThan(MAX_IMAGE_BYTES);

      // Verify PNG decodes cleanly back to 1024x1024 RGBA
      const decoded = decodePng(png);
      expect(decoded.width).toBe(CARD_SIZE);
      expect(decoded.height).toBe(CARD_SIZE);
      expect(decoded.data.length).toBe(CARD_SIZE * CARD_SIZE * 4);
    }
  });

  it("renders visually distinct PNGs across all 4 rarities and all 4 mutations", () => {
    const rarityHashes = new Set<string>();
    for (let rarityId = 0; rarityId < 4; rarityId += 1) {
      rarityHashes.add(sha256(renderVariantPng({ speciesId: 0, rarityId, mutationId: 0 })));
    }
    expect(rarityHashes.size).toBe(4);

    const mutationHashes = new Set<string>();
    for (let mutationId = 0; mutationId < 4; mutationId += 1) {
      mutationHashes.add(sha256(renderVariantPng({ speciesId: 4, rarityId: 1, mutationId })));
    }
    expect(mutationHashes.size).toBe(4);
  });
});

describe("uri and u64 validation", () => {
  it("builds deterministic image and creature metadata paths and URLs", () => {
    const variant = parseVariantKey("sprinkle-shark-rare-gold");
    expect(variantImagePath(variant)).toBe("images/sprinkle-shark-rare-gold.png");
    expect(variantImagePath("sprinkle-shark-rare-gold")).toBe(
      "images/sprinkle-shark-rare-gold.png",
    );
    expect(variantImageUri(variant, "https://example.com/nft/")).toBe(
      "https://example.com/nft/images/sprinkle-shark-rare-gold.png",
    );

    expect(creatureMetadataPath(0n)).toBe("creatures/0.json");
    expect(creatureMetadataPath("42")).toBe("creatures/42.json");
    expect(creatureMetadataUri(9007199254740993n, "https://example.com/nft///")).toBe(
      "https://example.com/nft/creatures/9007199254740993.json",
    );
  });

  it("requires an explicit METADATA_BASE_URL and rejects missing values", () => {
    expect(resolveMetadataBaseUrl({ METADATA_BASE_URL: "https://example.com/meta/" })).toBe(
      "https://example.com/meta",
    );
    expect(() => resolveMetadataBaseUrl({})).toThrow(/METADATA_BASE_URL/);
    expect(() => resolveMetadataBaseUrl({ METADATA_BASE_URL: "   " })).toThrow(
      /METADATA_BASE_URL/,
    );
    expect(() => variantImageUri("pebblehog-common-none", "")).toThrow(/Base URL/);
    expect(() => creatureMetadataUri(1n, "ftp://example.com")).toThrow(/protocol/);
  });

  it("preserves u64 ids above 2^53 and rejects JS numbers or out-of-range values", () => {
    const aboveMaxSafe = 9007199254740993n; // 2^53 + 1
    expect(parseU64(aboveMaxSafe)).toBe(aboveMaxSafe);
    expect(parseU64("18446744073709551615")).toBe(MAX_U64);

    expect(() => parseU64(-1n)).toThrow(RangeError);
    expect(() => parseU64(MAX_U64 + 1n)).toThrow(RangeError);
    expect(() => parseU64("18446744073709551616")).toThrow(RangeError);
    expect(() => parseU64("01")).toThrow(RangeError);
    expect(() => parseU64("-5")).toThrow(RangeError);
    expect(() => parseU64(" 42 ")).toThrow(RangeError);

    // Runtime check for unsafe JS number callers
    expect(() => parseU64(42 as unknown as string, "creatureId")).toThrow(TypeError);
  });
});

describe("metadata JSON builder", () => {
  it("emits Metaplex Core compatible JSON and omits unknown provenance and external_url", () => {
    const metadata = buildCreatureMetadata({
      variant: { speciesId: 10, rarityId: 2, mutationId: 0 },
      baseUrl: "https://example.com/v1/",
    });

    expect(metadata).toEqual({
      name: "Sprinkle Shark",
      description: "An Epic Sprinkle Shark from Snatchers. Earns 48 cash/s on a base pedestal.",
      image: "https://example.com/v1/images/sprinkle-shark-epic-none.png",
      attributes: [
        { trait_type: "Species", value: "Sprinkle Shark" },
        { trait_type: "Rarity", value: "Epic" },
        { trait_type: "Mutation", value: "None" },
        { trait_type: "Income Per Second", value: 48 },
      ],
      properties: {
        files: [
          {
            uri: "https://example.com/v1/images/sprinkle-shark-epic-none.png",
            type: "image/png",
          },
        ],
        category: "image",
      },
    });
    expect("external_url" in metadata).toBe(false);
  });

  it("preserves u64 creatureId and roomId above 2^53 verbatim through JSON serialization", () => {
    const hugeCreatureId = 18446744073709551615n; // u64::MAX
    const hugeRoomId = "9007199254740999"; // > 2^53
    const buyer = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

    const metadata = buildCreatureMetadata({
      variant: { speciesId: 11, rarityId: 3, mutationId: 3 },
      baseUrl: "https://example.com/assets",
      externalUrl: "https://example.com/creatures/18446744073709551615/",
      provenance: {
        creatureId: hugeCreatureId,
        roomId: hugeRoomId,
        timesStolen: 3,
        originalBuyer: buyer,
      },
    });

    const jsonText = serializeCreatureMetadata(metadata);
    const parsed = JSON.parse(jsonText) as typeof metadata;

    expect(parsed.name).toBe("Rainbow Quackazoid #18446744073709551615");
    expect(parsed.external_url).toBe("https://example.com/creatures/18446744073709551615");
    expect(parsed.properties.category).toBe("image");
    expect(parsed.properties.files).toEqual([
      {
        uri: "https://example.com/assets/images/quackazoid-legendary-rainbow.png",
        type: "image/png",
      },
    ]);

    const attrMap = new Map(parsed.attributes.map((a) => [a.trait_type, a.value]));
    expect(attrMap.get("Species")).toBe("Quackazoid");
    expect(attrMap.get("Rarity")).toBe("Legendary");
    expect(attrMap.get("Mutation")).toBe("Rainbow");
    expect(attrMap.get("Income Per Second")).toBe(588);
    expect(attrMap.get("Creature ID")).toBe("18446744073709551615");
    expect(typeof attrMap.get("Creature ID")).toBe("string");
    expect(attrMap.get("Room ID")).toBe("9007199254740999");
    expect(typeof attrMap.get("Room ID")).toBe("string");
    expect(attrMap.get("Times Stolen")).toBe(3);
    expect(attrMap.get("Original Buyer")).toBe(buyer);
  });

  it("rejects numeric creatureId in provenance", () => {
    expect(() =>
      buildCreatureMetadata({
        variant: { speciesId: 0, rarityId: 0, mutationId: 0 },
        baseUrl: "https://example.com",
        provenance: { creatureId: 123 as unknown as string },
      }),
    ).toThrow(TypeError);
  });
});

describe("storage", () => {
  it("LocalStorage writes files and blocks directory traversal", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "snatchers-meta-test-"));
    try {
      const storage = new LocalStorage(tmpDir);
      const payload = Buffer.from('{"ok":true}\n', "utf8");
      const result = await storage.putObject({
        key: "creatures/9007199254740993.json",
        body: payload,
        contentType: JSON_CONTENT_TYPE,
        cacheControl: METADATA_CACHE_CONTROL,
      });

      expect(result.key).toBe("creatures/9007199254740993.json");
      expect(result.bytes).toBe(payload.byteLength);
      const written = await readFile(result.location);
      expect(written.equals(payload)).toBe(true);

      await expect(
        storage.putObject({
          key: "../escape.json",
          body: "bad",
          contentType: JSON_CONTENT_TYPE,
        }),
      ).rejects.toThrow();
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("SupabaseStorage calls upload exactly once per object with fake client, upsert, contentType, and cacheControl", async () => {
    const calls: Array<{
      bucket: string;
      path: string;
      bytes: number;
      options: SupabaseStorageUploadOptions | undefined;
    }> = [];

    const fakeClient: SupabaseStorageClientLike = {
      storage: {
        from(bucketId: string) {
          return {
            async upload(
              objectPath: string,
              fileBody: Uint8Array | Buffer,
              fileOptions?: SupabaseStorageUploadOptions,
            ) {
              calls.push({
                bucket: bucketId,
                path: objectPath,
                bytes: fileBody.byteLength,
                options: fileOptions,
              });
              return { data: { path: objectPath }, error: null };
            },
          };
        },
      },
    };

    const storage = new SupabaseStorage({
      client: fakeClient,
      env: { METADATA_SUPABASE_BUCKET: "snatchers-nft-assets" },
    });

    const imageBody = Buffer.from([137, 80, 78, 71]);
    const jsonBody = '{"name":"Pebblehog"}\n';

    const imgRes = await storage.putObject({
      key: "images/pebblehog-common-none.png",
      body: imageBody,
      contentType: IMAGE_CONTENT_TYPE,
      cacheControl: IMAGE_CACHE_CONTROL,
    });
    const jsonRes = await storage.putObject({
      key: "creatures/9007199254740995.json",
      body: jsonBody,
      contentType: JSON_CONTENT_TYPE,
      cacheControl: METADATA_CACHE_CONTROL,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      bucket: "snatchers-nft-assets",
      path: "images/pebblehog-common-none.png",
      bytes: 4,
      options: {
        contentType: "image/png",
        cacheControl: "31536000",
        upsert: true,
      },
    });
    expect(calls[1]).toEqual({
      bucket: "snatchers-nft-assets",
      path: "creatures/9007199254740995.json",
      bytes: Buffer.byteLength(jsonBody, "utf8"),
      options: {
        contentType: "application/json; charset=utf-8",
        cacheControl: "3600",
        upsert: true,
      },
    });
    expect(imgRes.location).toBe(
      "supabase://snatchers-nft-assets/images/pebblehog-common-none.png",
    );
    expect(jsonRes.location).toBe(
      "supabase://snatchers-nft-assets/creatures/9007199254740995.json",
    );
  });

  it("SupabaseStorage throws when upload returns an error", async () => {
    const failingClient: SupabaseStorageClientLike = {
      storage: {
        from() {
          return {
            async upload() {
              return { data: null, error: { message: "bucket not found" } };
            },
          };
        },
      },
    };
    const storage = new SupabaseStorage({ bucket: "test-bucket", client: failingClient });

    await expect(
      storage.putObject({
        key: "images/mopsy-common-none.png",
        body: Buffer.from([1, 2, 3]),
        contentType: IMAGE_CONTENT_TYPE,
      }),
    ).rejects.toThrow(/bucket not found/);
  });

  it("extracts seconds from Cache-Control headers cleanly", () => {
    expect(toSupabaseCacheControlSeconds("public, max-age=31536000, immutable")).toBe("31536000");
    expect(toSupabaseCacheControlSeconds("max-age=600")).toBe("600");
    expect(toSupabaseCacheControlSeconds("120")).toBe("120");
    expect(toSupabaseCacheControlSeconds(undefined)).toBe("3600");
  });
});

describe("CLI arg parsing", () => {
  it("parses --out and --contact-sheet arguments cleanly", () => {
    const parsed = parseCliArgs(
      ["--", "--out", "dist/metadata-out", "--contact-sheet=/tmp/sheet.png"],
      "/workspace/repo",
    );
    expect(parsed.outDir).toBe("/workspace/repo/dist/metadata-out");
    expect(parsed.contactSheetPath).toBe("/tmp/sheet.png");
    expect(parsed.tileSize).toBe(256);

    expect(() => parseCliArgs(["--unknown"])).toThrow(/Unknown CLI argument/);
  });
});
