import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generateConstantsRs } from "./generate-rs.ts";
import { generateConstantsTs } from "./generate-ts.ts";
import type { JsonSchema, RawArenaData, RawGameConfig } from "./types.ts";
import { validateArenaAgainstConfig, validateGameConfig } from "./validate.ts";

const CODEGEN_DIR = dirname(fileURLToPath(import.meta.url));
export const SHARED_DIR = resolve(CODEGEN_DIR, "..");
export const REPO_ROOT = resolve(SHARED_DIR, "..", "..");
export const CONFIG_PATH = resolve(SHARED_DIR, "game-config.json");
export const SCHEMA_PATH = resolve(SHARED_DIR, "game-config.schema.json");
export const ARENA_PATH = resolve(SHARED_DIR, "map", "arena.json");
export const TS_OUTPUT_PATH = resolve(SHARED_DIR, "src", "constants.ts");
export const RS_OUTPUT_PATH = resolve(REPO_ROOT, "programs", "snatchers", "src", "constants.rs");

export interface CodegenOutputResult {
  outputPath: string;
  changed: boolean;
}

export interface RunCodegenResult {
  changed: boolean;
  outputPath: string;
  outputs: CodegenOutputResult[];
}

export function loadConfigAndSchema(): {
  config: RawGameConfig;
  schema: JsonSchema;
} {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as JsonSchema;
  const rawConfig: unknown = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));

  const result = validateGameConfig(rawConfig, schema);
  if (!result.valid) {
    throw new Error(
      `Invalid game-config.json:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`,
    );
  }

  return { config: rawConfig as RawGameConfig, schema };
}

export function loadArenaAndValidate(config: RawGameConfig): RawArenaData {
  const arena = JSON.parse(readFileSync(ARENA_PATH, "utf8")) as RawArenaData;
  const result = validateArenaAgainstConfig(arena, config);
  if (!result.valid) {
    throw new Error(`Invalid map/arena.json:\n${result.errors.map((e) => `  - ${e}`).join("\n")}`);
  }
  return arena;
}

export function runCodegen(options: { check?: boolean } = {}): RunCodegenResult {
  const { config } = loadConfigAndSchema();
  const arena = loadArenaAndValidate(config);

  const targets: ReadonlyArray<{ outputPath: string; generated: string }> = [
    { outputPath: TS_OUTPUT_PATH, generated: generateConstantsTs(config) },
    { outputPath: RS_OUTPUT_PATH, generated: generateConstantsRs(config, arena) },
  ];

  const outputs: CodegenOutputResult[] = targets.map(({ outputPath, generated }) => {
    const existing = existsSync(outputPath) ? readFileSync(outputPath, "utf8") : null;
    const changed = existing !== generated;
    return { outputPath, changed };
  });

  const stale = outputs.filter((o) => o.changed);
  if (options.check) {
    if (stale.length > 0) {
      const list = stale.map((o) => o.outputPath).join(", ");
      throw new Error(`Generated file(s) out of date: ${list}. Run \`pnpm codegen\`.`);
    }
    return { changed: false, outputPath: TS_OUTPUT_PATH, outputs };
  }

  targets.forEach(({ outputPath, generated }, index) => {
    if (outputs[index]!.changed) {
      writeFileSync(outputPath, generated, "utf8");
    }
  });

  return {
    changed: stale.length > 0,
    outputPath: TS_OUTPUT_PATH,
    outputs,
  };
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const check = process.argv.includes("--check");
  try {
    const { outputs } = runCodegen({ check });
    for (const { outputPath, changed } of outputs) {
      if (check) {
        console.log(`codegen: up to date (${outputPath})`);
      } else if (changed) {
        console.log(`codegen: wrote ${outputPath}`);
      } else {
        console.log(`codegen: no changes (${outputPath})`);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
