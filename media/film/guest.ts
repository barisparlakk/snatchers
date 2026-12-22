import type { BrowserContext, Page } from "@playwright/test";
import type { RoundFeed } from "../../packages/sdk/dist/index.js";
import { Fatal, poll } from "./chain.ts";
import type { FilmLog } from "./log.ts";

const BURNER_KEY = "snatchers:guest-burner";

/** A player who has seen the tutorial doesn't get it again. */
export async function skipTutorial(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    try {
      localStorage.setItem("snatchers.tutorial", JSON.stringify({ version: 1, status: "seen" }));
    } catch {
      // about:blank has no storage
    }
  });
}

export async function waitForRound(page: Page, log: FilmLog): Promise<void> {
  const arena = page.locator("main[data-phase]");
  let shown = "";
  await poll("The round didn't start", 150_000, async () => {
    const phase = await arena.getAttribute("data-phase");
    if (phase === "playing") return true;
    const text = (await arena.locator("section").first().innerText()).split("\n")[0]!;
    if (text !== shown) log.add("page says", { text: (shown = text) });
    if (phase === "failed" || phase === "over") throw new Fatal(`The page says: ${text}`);
    return false;
  }, 200);
}

/** The guest's seat, by the public half of the key in this browser. */
export async function findSeat(page: Page, feed: RoundFeed): Promise<number> {
  const publicKey = await page.evaluate(
    (key) => (JSON.parse(localStorage.getItem(key) ?? "[]") as number[]).slice(32),
    BURNER_KEY,
  );
  return feed.snapshot.room!.players.findIndex((player) =>
    Buffer.from(player.toBytes()).equals(Buffer.from(publicKey)),
  );
}
