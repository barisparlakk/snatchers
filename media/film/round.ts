/**
 * Films one live round, from the first step to the cash-out:
 *
 *   caffeinate -d node media/film/round.ts <take name>
 *
 * Writes media/takes/<name>.mkv and <name>.jsonl, a log with the epoch time of every event.
 * FILM_STATE_DIR keeps the guest's browser state, which holds a devnet key. Keep it out of the repo.
 */
import { mkdirSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createChainReader, creatureLabel, openFeed, settledCreatures, sleep } from "./chain.ts";
import { playForCamera } from "./director.ts";
import { findSeat, skipTutorial, waitForRound } from "./guest.ts";
import { FilmLog } from "./log.ts";
import { Pilot } from "./pilot.ts";
import { film, openStage } from "./record.ts";

const TAKES = fileURLToPath(new URL("../takes/", import.meta.url));
const name = process.argv[2] ?? "take";
const stateDir = process.env.FILM_STATE_DIR;
if (!stateDir) throw new Error("Set FILM_STATE_DIR to a folder outside the repo");
mkdirSync(TAKES, { recursive: true });

const log = new FilmLog(`${TAKES}${name}.jsonl`);
const { browser, context, page } = await openStage();
page.on("pageerror", (error) => log.add("page error", { text: error.message }));
page.on("console", (message) => {
  if (["error", "warning"].includes(message.type())) log.add("console", { text: message.text().slice(0, 300) });
});
await skipTutorial(context);
await page.goto("/");
await page.getByRole("link", { name: "Play as guest" }).click();
await waitForRound(page, log);
const take = await film(page, `${TAKES}${name}.mkv`);
await log.watchScreen(page);

const room = /\/play\/(\d+)/.exec(page.url())![1]!;
const chain = createChainReader();
const feed = await openFeed(chain, room);
const seat = await findSeat(page, feed);
log.add("room", { room, seat, seats: feed.snapshot.players.size });
log.watchRoom(feed, seat);
const pilot = new Pilot({ page, feed, seat, log: (text) => log.add(`pilot: ${text}`) });
try {
  while (pilot.msLeft > 0) {
    // One missed step must not cost the round.
    await playForCamera(pilot, log).catch((error: unknown) => log.add("missed", { text: String(error) }));
  }
  log.add("bell", { owns: pilot.owned.map(creatureLabel) });
  await pilot.dispose();

  const over = page.locator("section[aria-labelledby=round-over-title]");
  await over.waitFor({ timeout: 30_000 });
  log.add("ranking", { text: await over.getByRole("heading", { level: 1 }).innerText() });
  const buttons = over.getByRole("button", { name: "Cash out as NFT" });
  await buttons.first().or(over.getByText("Nothing left on your pedestals")).waitFor({ timeout: 120_000 });
  log.add("settled", { creatures: (await settledCreatures(chain, room, seat)).map(creatureLabel) });
  if ((await buttons.count()) > 0) {
    await buttons.first().scrollIntoViewIfNeeded();
    await sleep(2_500);
    log.add("cash out", { creature: await over.locator("ul > li").first().innerText() });
    await buttons.first().click();
    const link = over.getByRole("link", { name: /NFT minted/ }).first();
    await link.waitFor({ timeout: 60_000 });
    log.add("minted", { href: await link.getAttribute("href") });
    await sleep(5_000);
  }
} catch (error) {
  log.add("failed", { text: String(error) });
} finally {
  await context.storageState({ path: `${stateDir}/${name}.json` });
  await chmod(`${stateDir}/${name}.json`, 0o600);
  await take.stop();
  await feed.close();
  await browser.close();
  const stats = await take.finish();
  log.add("film", { startedAt: stats.startedAt, seconds: stats.seconds, perSecond: stats.perSecond.join(" ") });
}
