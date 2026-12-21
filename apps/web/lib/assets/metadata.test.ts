import { describe, expect, it, vi } from "vitest";
import { cleanLabel, fetchCreatureMetadata, parseCreatureMetadata, toHttpsUrl } from "./metadata";

const DOCUMENT = {
  name: "Gold Frogsworth #12",
  image: "https://example.com/images/frogsworth-rare-gold.png",
  attributes: [
    { trait_type: "Species", value: "Frogsworth" },
    { trait_type: "Rarity", value: "Rare" },
    { trait_type: "Mutation", value: "Gold" },
    { trait_type: "Income Per Second", value: 12 },
  ],
};
const URI = "https://example.com/12.json";

describe("parseCreatureMetadata", () => {
  it("maps known traits to the game tables", () => {
    const metadata = parseCreatureMetadata(DOCUMENT);
    expect(metadata?.species?.key).toBe("frogsworth");
    expect(metadata?.rarity?.key).toBe("rare");
    expect(metadata?.mutation?.key).toBe("gold");
    expect(metadata?.imageUrl).toBe(DOCUMENT.image);
  });

  it("keeps nothing it doesn't recognise", () => {
    expect(
      parseCreatureMetadata({
        name: 5,
        image: "javascript:alert(1)",
        attributes: [null, { trait_type: "Rarity", value: "Mythic" }, { trait_type: 1 }],
      }),
    ).toEqual({ name: null, imageUrl: null, species: null, rarity: null, mutation: null });
    expect(parseCreatureMetadata([])).toBeNull();
    expect(parseCreatureMetadata("text")).toBeNull();
  });

  it("strips control and direction override characters and limits length", () => {
    expect(cleanLabel("a‮b\n\u0000c")).toBe("a b c");
    expect(cleanLabel(" ​ ")).toBeNull();
    expect(cleanLabel("x".repeat(500))).toHaveLength(80);
  });

  it("accepts only https URLs without credentials", () => {
    expect(toHttpsUrl("http://example.com/a")).toBeNull();
    expect(toHttpsUrl("data:image/png;base64,AA")).toBeNull();
    expect(toHttpsUrl("https://user:pw@example.com/a")).toBeNull();
    expect(toHttpsUrl("/relative")).toBeNull();
  });
});

describe("fetchCreatureMetadata", () => {
  it("fetches without credentials and parses", async () => {
    const fetchImpl = vi.fn(async () => Response.json(DOCUMENT));
    const metadata = await fetchCreatureMetadata(URI, { fetchImpl });
    expect(metadata?.name).toBe("Gold Frogsworth #12");
    expect(fetchImpl).toHaveBeenCalledWith(URI, expect.objectContaining({ credentials: "omit" }));
  });

  it("never requests a URL that isn't https", async () => {
    const fetchImpl = vi.fn(async () => Response.json(DOCUMENT));
    expect(await fetchCreatureMetadata("http://example.com/12.json", { fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("stops reading a body over the limit even without a content-length", async () => {
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new Uint8Array(1024).fill(32));
      },
    });
    const fetchImpl = async () => new Response(body);
    expect(await fetchCreatureMetadata(URI, { fetchImpl, maxBytes: 4096 })).toBeNull();
    expect(chunks).toBeLessThan(10);
  });

  it("returns null on timeout, HTTP errors, bad JSON and network errors", async () => {
    const hang = (_: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    expect(await fetchCreatureMetadata(URI, { fetchImpl: hang, timeoutMs: 5 })).toBeNull();
    for (const fetchImpl of [
      async () => new Response("{}", { status: 500 }),
      async () => new Response("<html>"),
      () => Promise.reject(new Error("offline")),
    ]) {
      expect(await fetchCreatureMetadata(URI, { fetchImpl })).toBeNull();
    }
  });
});
