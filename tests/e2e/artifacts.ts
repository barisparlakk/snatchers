import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import type { MintedAsset } from "./chain.ts";

export const ARTIFACTS_DIR = fileURLToPath(new URL(".artifacts/", import.meta.url));

/** Where the game keeps the guest's key pair: 64 numbers, the secret half first. */
export const BURNER_STORAGE_KEY = "snatchers:guest-burner";

export interface Cashout extends MintedAsset {
  readonly room: string;
  /** Base58 public key of the guest who owns the asset. */
  readonly owner: string;
}

/**
 * Keeps the wallet of a finished run for tests that need an owner of a real NFT. The files hold a
 * devnet secret key, so only this user can read them, and nothing here ever prints it. Playwright
 * records what `evaluate` returns, so no trace may be running during this call.
 */
export async function saveCashout(page: Page, cashout: Cashout): Promise<void> {
  const burnerSecretKey = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null") as number[] | null,
    BURNER_STORAGE_KEY,
  );
  if (burnerSecretKey?.length !== 64) throw new Error("The guest's key is not in localStorage");
  const text = `${JSON.stringify({ ...cashout, burnerSecretKey })}\n`;
  await mkdir(ARTIFACTS_DIR, { recursive: true });
  for (const name of [`cashout-${cashout.room}.json`, "last-cashout.json"]) {
    // The mode only applies to a new file.
    await rm(ARTIFACTS_DIR + name, { force: true });
    await writeFile(ARTIFACTS_DIR + name, text, { mode: 0o600 });
  }
}

/** One line per run, passed or failed. */
export async function logRun(run: Readonly<Record<string, unknown>>): Promise<void> {
  await mkdir(ARTIFACTS_DIR, { recursive: true });
  await appendFile(`${ARTIFACTS_DIR}runs.jsonl`, `${JSON.stringify(run)}\n`);
}
