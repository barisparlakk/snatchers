// Builds the market program in the format devnet accepts and records which source it came from.
// Needs `cargo build-sbf` from the Solana (Agave) release on PATH. With `--check` it only compares
// a fresh build with the record.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ARTIFACTS_DIR, loadSdk, REPO_ROOT, runMain } from "./lib/common.mjs";
import {
  BUILD_RECORD,
  embedsKey,
  readBuildRecord,
  SBPF_ARCH,
  sbpfVersion,
  sha256,
  sourceDigest,
  TOOLS_VERSION,
} from "./lib/program.mjs";

runMain(async () => {
  const { values: flags } = parseArgs({ options: { check: { type: "boolean", default: false } } });
  const { SNATCHERS_MARKET_PROGRAM_ID } = await loadSdk();

  mkdirSync(ARTIFACTS_DIR, { recursive: true, mode: 0o700 });
  const before = sourceDigest();
  const args = ["build-sbf", "--tools-version", TOOLS_VERSION, "--arch", SBPF_ARCH];
  const built = spawnSync("cargo", [...args, "--sbf-out-dir", ARTIFACTS_DIR, "--", "--locked"], {
    cwd: resolve(REPO_ROOT, "programs/snatchers-market"),
    stdio: "inherit",
  });
  if (built.error) throw new Error(`Can't run cargo (${built.error.code}). Is it on PATH?`);
  if (built.status !== 0) throw new Error("The build failed");
  // The tool adds a random program keypair, which isn't the market's.
  rmSync(resolve(ARTIFACTS_DIR, "snatchers_market-keypair.json"), { force: true });
  if (sourceDigest() !== before) throw new Error("The source changed during the build");

  const path = resolve(ARTIFACTS_DIR, "snatchers_market.so");
  const so = readFileSync(path);
  if (!embedsKey(so, SNATCHERS_MARKET_PROGRAM_ID.toBuffer())) {
    throw new Error("The build doesn't contain the SDK's market program id");
  }
  const record = {
    sourceSha256: before,
    soSha256: sha256(so),
    soSize: so.length,
    sbpfVersion: sbpfVersion(so),
    toolsVersion: TOOLS_VERSION,
  };
  console.log(`\n${path}\n${JSON.stringify(record, null, 2)}`);
  if (flags.check) {
    const known = readBuildRecord();
    const different = Object.keys(record).filter((key) => record[key] !== known[key]);
    if (different.length > 0) throw new Error(`build.json has another ${different.join(", ")}`);
    console.log("Same as build.json.");
    return;
  }
  writeFileSync(BUILD_RECORD, `${JSON.stringify(record, null, 2)}\n`);
  console.log("Recorded in build.json. Commit it with the source it describes.");
});
