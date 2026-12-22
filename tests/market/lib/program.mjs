// What a built program file contains, and which source it came from.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { REPO_ROOT } from "./common.mjs";

export const BUILD_RECORD = resolve(REPO_ROOT, "tests/market/build.json");
/** Devnet refuses new sBPF v0 to v2 programs, so this differs from `pnpm build:program`. */
export const TOOLS_VERSION = "v1.57";
export const SBPF_ARCH = "v3";

/** Everything `cargo build-sbf` compiles for the market. The market links the game crate. */
const SOURCES = [
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "programs/snatchers/Cargo.toml",
  "programs/snatchers/src",
  "programs/snatchers-market/Cargo.toml",
  "programs/snatchers-market/src",
];

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function filesUnder(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .filter((name) => name !== ".DS_Store")
    .flatMap((name) => filesUnder(resolve(path, name)));
}

/** One hash over the paths and contents of the program's source files as they are on disk. */
export function sourceDigest(root = REPO_ROOT) {
  const files = SOURCES.flatMap((source) => filesUnder(resolve(root, source)))
    .map((path) => [relative(root, path).split(sep).join("/"), path])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const hash = createHash("sha256");
  for (const [name, path] of files) hash.update(`${name}\0${sha256(readFileSync(path))}\n`);
  return hash.digest("hex");
}

export function readBuildRecord() {
  return JSON.parse(readFileSync(BUILD_RECORD, "utf8"));
}

/** Checks the ELF header and returns the sBPF version, which the linker writes to `e_flags`. */
export function sbpfVersion(so) {
  const isElf64 = so.length > 64 && so.readUInt32BE(0) === 0x7f454c46 && so[4] === 2;
  const machine = isElf64 ? so.readUInt16LE(18) : 0;
  if (machine !== 247 && machine !== 263) throw new Error("The .so isn't a Solana program");
  return so.readUInt32LE(48);
}

const LDDW = 0x18;

/**
 * True when the program holds this key, as 32 bytes or as the four 64-bit constants the compiler
 * makes of a key comparison. Each constant is a `lddw`: its halves are 8 bytes apart.
 */
export function embedsKey(so, key) {
  if (so.includes(key)) return true;
  return [0, 8, 16, 24].every((start) => {
    const low = key.subarray(start, start + 4);
    const high = key.subarray(start + 4, start + 8);
    for (let at = so.indexOf(low); at !== -1; at = so.indexOf(low, at + 1)) {
      const isLoad = at >= 4 && (at - 4) % 8 === 0 && so[at - 4] === LDDW;
      if (isLoad && so.subarray(at + 8, at + 12).equals(high)) return true;
    }
    return false;
  });
}
