import { describe, expect, it, vi } from "vitest";
import { isSampleRequested } from "../../lib/assets/sampleMode";
import type { ChainConfig } from "../../lib/wallet/cluster";
import { openSession } from "./openSession";

const loaded = vi.hoisted(() => ({ sample: 0 }));
vi.mock("./sampleSource", async (importOriginal) => {
  loaded.sample += 1;
  return importOriginal();
});

const CONFIG: ChainConfig = {
  cluster: "devnet",
  rpcUrl: "https://api.devnet.solana.com",
  collection: "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d",
};

describe("sample mode", () => {
  it("is on only for exactly mock=1", () => {
    expect(isSampleRequested({ mock: "1" })).toBe(true);
    for (const mock of [undefined, "", "0", "true", "11", ["1"], ["1", "1"]]) {
      expect(isSampleRequested({ mock })).toBe(false);
    }
  });

  it("never loads the fixtures for a real page, configured or not", async () => {
    expect(await openSession(null, false)).toBeNull();
    const session = await openSession(CONFIG, false);
    expect(session?.sampleSigner).toBeNull();
    expect(loaded.sample).toBe(0);
  });

  it("opens fixtures that can't sign or send", async () => {
    const session = await openSession(CONFIG, true);
    expect(loaded.sample).toBe(1);
    const { source, sampleSigner } = session!;
    await expect(sampleSigner!.signTransaction({} as never)).rejects.toThrow();
    const [item] = await source.loadMarket();
    const outcome = await source.submit(
      sampleSigner!,
      { kind: "cancel", listing: item!.listing },
      () => undefined,
    );
    expect(outcome).toEqual({ ok: false, kind: "sample" });
  });
});
