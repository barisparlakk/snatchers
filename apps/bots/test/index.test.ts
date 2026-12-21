import { describe, expect, it } from "vitest";

describe("@snatchers/bots", () => {
  it("loads its entry module", async () => {
    const mod = await import("../src/index.js");
    expect(typeof mod).toBe("object");
  });
});
