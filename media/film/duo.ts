/**
 * Films one room in two browsers at once, for the split screen: two guests who play against each
 * other and the bots. Each window is as wide as its half of the frame.
 *
 *   caffeinate -d node media/film/duo.ts <take name> [seconds to film]
 *
 * Writes <name>-a.mkv and <name>-b.mkv. Cut both at the same epoch time.
 */
import { fileURLToPath } from "node:url";
import { ARENA_CONTRACT } from "../../packages/shared/dist/index.js";
import { createChainReader, openFeed, poll, sleep } from "./chain.ts";
import { findSeat, skipTutorial, waitForRound } from "./guest.ts";
import { FilmLog } from "./log.ts";
import { Pilot } from "./pilot.ts";
import { film, openStage } from "./record.ts";

const TAKES = fileURLToPath(new URL("../takes/", import.meta.url));
const [name = "duo", seconds = "70"] = process.argv.slice(2);
const HALF_WIDTH = 640;

const log = new FilmLog(`${TAKES}${name}.jsonl`);
const a = await openStage({ width: HALF_WIDTH });
const b = await openStage({ width: HALF_WIDTH, left: HALF_WIDTH + 20 });
try {
  await Promise.all([skipTutorial(a.context), skipTutorial(b.context)]);
  await a.page.goto("/play/lobby");
  await a.page.getByRole("button", { name: "Wait for friends" }).click({ timeout: 60_000 });
  const invite = await poll("No invite link", 60_000, async () => /\/play\/\d+$/.exec(a.page.url())?.[0]);
  log.add("invite", { invite });
  await b.page.goto(invite);
  await b.page.getByText("Waiting for the round to start").waitFor({ timeout: 60_000 });
  await a.page.getByRole("button", { name: "Start the round" }).click();
  await Promise.all([waitForRound(a.page, log), waitForRound(b.page, log)]);

  const feed = await openFeed(createChainReader(), /\d+$/.exec(invite)![0]);
  const pilots = await Promise.all(
    [a.page, b.page].map(async (page, index) => {
      const seat = await findSeat(page, feed);
      log.add("seat", { player: index, seat, seats: feed.snapshot.players.size });
      return new Pilot({ page, feed, seat, log: (text) => log.add(`${"ab"[index]}: ${text}`) });
    }),
  );
  const takes = await Promise.all([
    film(a.page, `${TAKES}${name}-a.mkv`),
    film(b.page, `${TAKES}${name}-b.mkv`),
  ]);
  const until = Date.now() + Number(seconds) * 1_000;
  await Promise.all(pilots.map((pilot, index) => meetAtTheBelt(pilot, index, until)));
  await Promise.all(pilots.map((pilot) => pilot.dispose()));
  await Promise.all(takes.map((take) => take.stop()));
  await feed.close();
  await Promise.all([a.browser.close(), b.browser.close()]);
  for (const take of takes) {
    const { startedAt, seconds: length, perSecond } = await take.finish();
    log.add("film", { startedAt, seconds: length, perSecond: perSecond.join(" ") });
  }
} finally {
  await Promise.all([a.browser.close(), b.browser.close()]);
}

/** Both run laps around the middle of the belt, half a lap apart, so each sees the other pass by. */
async function meetAtTheBelt(pilot: Pilot, index: number, until: number): Promise<void> {
  const { x, y } = ARENA_CONTRACT.belt.spawnPx;
  const lap = [
    { x: x - 130, y: y - 110 },
    { x: x + 130, y: y - 110 },
    { x: x + 130, y: y + 110 },
    { x: x - 130, y: y + 110 },
  ];
  for (let step = index * 2; Date.now() < until && pilot.isRunning; step += 1) {
    await pilot
      .walkTo(lap[step % lap.length]!, { within: 40, timeoutMs: 6_000, until: () => Date.now() > until })
      .catch(() => sleep(200));
  }
}
