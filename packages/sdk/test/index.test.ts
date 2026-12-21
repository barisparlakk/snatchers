import { describe, expect, it } from "vitest";

describe("@snatchers/sdk", () => {
  it("loads its entry module", async () => {
    const mod = await import("../src/index.js");
    expect(typeof mod).toBe("object");
  });
});
