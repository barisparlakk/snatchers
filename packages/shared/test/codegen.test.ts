import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../codegen/codegen.mjs", import.meta.url));

describe("codegen stub", () => {
  it("prints the placeholder message and exits 0", () => {
    const out = execFileSync(process.execPath, [script], { encoding: "utf8" });
    expect(out.trim()).toBe("codegen: not implemented yet (B-03 / S-03)");
  });
});
