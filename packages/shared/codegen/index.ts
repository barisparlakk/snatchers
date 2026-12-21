import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generateConstantsTs } from "./generate-ts.ts";
import type { JsonSchema, RawGameConfig } from "./types.ts";
import { validateGameConfig } from "./validate.ts";

const CODEGEN_DIR = dirname(fileURLToPath(import.meta.url));
export const SHARED_DIR = resolve(CODEGEN_DIR, "..");
export const CONFIG_PATH = resolve(SHARED_DIR, "game-config.json");
export const SCHEMA_PATH = resolve(SHARED_DIR, "game-config.schema.json");
export const TS_OUTPUT_PATH = resolve(SHARED_DIR, "src", "constants.ts");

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

export function runCodegen(options: { check?: boolean } = {}): {
  changed: boolean;
  outputPath: string;
} {
  const { config } = loadConfigAndSchema();
  const generated = generateConstantsTs(config);
  const existing = existsSync(TS_OUTPUT_PATH)
    ? readFileSync(TS_OUTPUT_PATH, "utf8")
    : null;
  const changed = existing !== generated;

  if (options.check) {
    if (changed) {
      throw new Error(
        `Generated file is out of date: ${TS_OUTPUT_PATH}. Run \`pnpm codegen\`.`,
      );
    }
    return { changed: false, outputPath: TS_OUTPUT_PATH };
  }

  if (changed) {
    writeFileSync(TS_OUTPUT_PATH, generated, "utf8");
  }
  return { changed, outputPath: TS_OUTPUT_PATH };
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const check = process.argv.includes("--check");
  try {
    const { changed, outputPath } = runCodegen({ check });
    if (check) {
      console.log(`codegen: up to date (${outputPath})`);
    } else if (changed) {
      console.log(`codegen: wrote ${outputPath}`);
    } else {
      console.log(`codegen: no changes (${outputPath})`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
