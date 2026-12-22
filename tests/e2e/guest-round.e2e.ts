import { writeFile } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { expect, test, type Page, type Request, type TestInfo } from "@playwright/test";
import type { RoundFeed } from "../../packages/sdk/dist/index.js";
import { ARTIFACTS_DIR, BURNER_STORAGE_KEY, logRun, saveCashout } from "./artifacts.ts";
import {
  Fatal,
  confirmMint,
  createChainReader,
  creatureLabel,
  describeRoom,
  openFeed,
  poll,
  settledCreatures,
  sleep,
} from "./chain.ts";
import { Pilot } from "./pilot.ts";
import { playUntilBell } from "./strategy.ts";

const ROUND_STARTS_WITHIN_MS = 120_000;
const FIRST_CREATURE_WITHIN_MS = 120_000;
/** The watcher saves a settled round to the database a few seconds later. */
const RESULTS_WITHIN_MS = 90_000;
/** The game's own requests take well under a second. */
const SLOW_REQUEST_MS = 5_000;

/** What a run leaves behind: a timeline, and for a failed one the step, a trace and the chain. */
class Recorder {
  readonly run: Record<string, unknown> = { startedAt: new Date().toISOString() };
  readonly pageErrors: string[] = [];
  feed: RoundFeed | undefined;
  private readonly startedAt = Date.now();
  private readonly pending = new Map<Request, number>();
  private readonly lines: string[] = [];
  private readonly page: Page;
  private readonly testInfo: TestInfo;

  constructor(page: Page, testInfo: TestInfo) {
    this.page = page;
    this.testInfo = testInfo;
    page.on("pageerror", (error) => this.pageError(`uncaught ${error.stack ?? error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") this.pageError(`console.error ${message.text()}`);
      if (message.type() === "warning") this.log(`page: console.warn ${message.text()}`);
    });
    page.on("request", (request) => this.pending.set(request, Date.now()));
    page.on("requestfinished", (request) => this.requestEnded(request));
    page.on("requestfailed", (request) => {
      this.requestEnded(request);
      this.log(`page: request failed, ${request.failure()?.errorText}: ${request.url()}`);
    });
    page.on("response", (response) => {
      if (response.status() >= 400) this.log(`page: HTTP ${response.status()} ${response.url()}`);
    });
  }

  readonly log = (message: string): void => {
    const at = ((Date.now() - this.startedAt) / 1000).toFixed(1).padStart(6);
    this.lines.push(`${at}  ${message}`);
  };

  async step<T>(name: string, body: () => Promise<T>): Promise<T> {
    this.log(`== ${name}`);
    try {
      return await test.step(name, body);
    } catch (error) {
      this.run.failedStep ??= name;
      this.log(`FAILED ${name}: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof Error) error.message = `Step "${name}" failed: ${error.message}`;
      throw error;
    }
  }

  async startTrace(): Promise<void> {
    // DOM snapshots on every key press would slow the player down.
    await this.page.context().tracing.start({ screenshots: true, snapshots: false });
    await this.page.context().tracing.startChunk();
  }

  /** Runs `body` with no trace. What was recorded before it is dropped. */
  async withoutTrace(body: () => Promise<void>): Promise<void> {
    const { tracing } = this.page.context();
    await tracing.stopChunk();
    await body();
    await tracing.startChunk();
  }

  async finish(status: "passed" | "failed"): Promise<void> {
    const { tracing } = this.page.context();
    if (status === "failed") {
      for (const request of [...this.pending.keys()]) this.requestEnded(request, "no answer yet");
      const path = this.testInfo.outputPath("trace.zip");
      await tracing.stopChunk({ path }).then(
        () => this.testInfo.attach("trace", { path, contentType: "application/zip" }),
        (error: unknown) => this.log(`no trace: ${String(error)}`),
      );
      const chain = this.feed && describeRoom(this.feed.snapshot, this.feed.clock.now());
      await this.attach("chain-state.json", JSON.stringify(chain ?? "no room yet", null, 2));
    }
    await this.attach("timeline.txt", stripVTControlCharacters(this.lines.join("\n")));
    const durationSec = Math.round((Date.now() - this.startedAt) / 1000);
    await logRun({ ...this.run, status, durationSec });
    const { room = "-", faucetSec = "-", resultsSec = "-", signature = "-" } = this.run;
    console.log(
      `room ${room} ${status} in ${durationSec} s, faucet ${faucetSec} s, results ${resultsSec} s, mint ${signature}`,
    );
  }

  private requestEnded(request: Request, outcome = "answered"): void {
    const ms = Date.now() - (this.pending.get(request) ?? Date.now());
    this.pending.delete(request);
    if (request.method() === "POST" && request.url().endsWith("/faucet")) {
      this.run.faucetSec = Number((ms / 1000).toFixed(1));
      this.log(`page: faucet ${outcome} after ${(ms / 1000).toFixed(1)} s`);
      return;
    }
    if (ms < SLOW_REQUEST_MS) return;
    this.log(`page: ${outcome} after ${(ms / 1000).toFixed(1)} s: ${request.method()} ${request.url()}`);
  }

  private pageError(message: string): void {
    this.pageErrors.push(message);
    this.log(`page: ${message}`);
  }

  private async attach(name: string, text: string): Promise<void> {
    const path = this.testInfo.outputPath(name);
    await writeFile(path, text);
    await this.testInfo.attach(name, { path });
  }
}

/** The room number and the seat of the guest, by the public half of the key in this browser. */
async function openPilot(page: Page, recorder: Recorder) {
  const room = /\/play\/(\d+)/.exec(page.url())?.[1];
  if (!room) throw new Error(`No room number in ${page.url()}`);
  recorder.run.room = room;
  const chain = createChainReader();
  const feed = await openFeed(chain, room);
  recorder.feed = feed;
  const publicKey = await page.evaluate(
    (key) => (JSON.parse(localStorage.getItem(key) ?? "[]") as number[]).slice(32),
    BURNER_STORAGE_KEY,
  );
  const seat = feed.snapshot.room!.players.findIndex((player) =>
    Buffer.from(player.toBytes()).equals(Buffer.from(publicKey)),
  );
  if (seat < 0) throw new Error(`The guest has no seat in room ${room}`);
  const owner = feed.snapshot.room!.players[seat]!;
  recorder.log(`room ${room}, seat ${seat}, wallet ${owner.toBase58()}`);
  return { room, chain, owner, pilot: new Pilot({ page, feed, seat, log: recorder.log }) };
}

async function playGuestRound(page: Page, recorder: Recorder): Promise<void> {
  const { step, log } = { step: recorder.step.bind(recorder), log: recorder.log };

  await step("guest lands on the site and presses Play as guest", async () => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("link", { name: "Play as guest" }).first().click();
    await expect(page).toHaveURL(/\/play\//);
  });

  const arena = page.locator("main[data-phase]");
  await step("a room with bots opens and the round starts", async () => {
    // The page tells the player what it waits for. The log shows how long each part took.
    let shown = "";
    await poll(
      "The round didn't start",
      ROUND_STARTS_WITHIN_MS,
      async () => {
        const phase = await arena.getAttribute("data-phase");
        const says = phase === "playing" ? phase : await arena.locator("section").innerText();
        const status = says.split("\n")[0]!;
        if (status !== shown) log(`page says: ${(shown = status)}`);
        if (phase === "failed" || phase === "over") throw new Fatal(`The page says: ${says}`);
        return phase === "playing";
      },
      200,
    );
    await expect(page.getByTestId("depot-hud")).toBeVisible();
  });
  const { room, chain, owner, pilot } = await step("find the guest's seat on the rollup", () =>
    openPilot(page, recorder),
  );

  const tutorial = page.getByTestId("tutorial-card");
  const income = page.getByTestId("hud-cash-income");
  try {
    await step("tutorial 1/4: move", async () => {
      await expect(tutorial).toHaveAttribute("data-step", "move");
      const { door, spawn } = pilot.home;
      const outside = { x: spawn.x, y: door.line.y1 - door.inwardNormal.y * 64 };
      await pilot.walkTo(outside);
      await expect(tutorial).toHaveAttribute("data-step", "buy");
    });

    await step("tutorial 2/4: buy a creature", async () => {
      const creature = await pilot.buy({ timeoutMs: FIRST_CREATURE_WITHIN_MS });
      if (!creature) throw new Error("Couldn't buy any creature");
      await expect(tutorial).toHaveAttribute("data-step", "place");
    });

    await step("tutorial 3/4: carry it home and place it", async () => {
      if (!(await pilot.place())) throw new Error("The bought creature never reached a pedestal");
      await expect(tutorial).toHaveAttribute("data-step", "steal");
    });

    await step("the creature earns income", async () => {
      // A bot may steal the first one right away. Then the next one has to earn.
      await poll("Cash doesn't grow with a creature on a pedestal", 60_000, async () => {
        if (pilot.owned.length === 0) {
          log("robbed before it earned anything, buying another one");
          if (await pilot.buy({ timeoutMs: 20_000 })) await pilot.place();
          return false;
        }
        const before = pilot.cash;
        await expect(income).toHaveText(/^\+(?!0\/s)/, { timeout: 2_000 });
        await sleep(2_500);
        log(`income ${await income.innerText()}, cash ${before} to ${pilot.cash}`);
        return pilot.cash > before;
      });
    });

    await step("play until the bell", async () => {
      const summary = await playUntilBell(pilot);
      log(`${JSON.stringify(summary)}, owns ${pilot.owned.map(creatureLabel).join(", ") || "nothing"}`);
      Object.assign(recorder.run, summary);
    });
  } finally {
    await pilot.dispose();
  }

  await step("tutorial 4/4: finished and not shown again", async () => {
    await expect(tutorial).toHaveCount(0);
    const saved = await page.evaluate(() => localStorage.getItem("snatchers.tutorial"));
    expect(JSON.parse(saved ?? "null")).toMatchObject({ status: "seen" });
  });

  const over = page.locator("section[aria-labelledby=round-over-title]");
  await step("the bell rings and the ranking shows", async () => {
    await expect(over).toBeVisible({ timeout: 30_000 });
    const players = recorder.feed!.snapshot.players.size;
    await expect(over.locator("ol > li")).toHaveCount(players);
    await expect(over.locator("ol > li", { hasText: "(You)" })).toHaveCount(1);
    log(`${await over.getByRole("heading", { level: 1 }).innerText()} of ${players}`);
  });

  const buttons = over.getByRole("button", { name: "Cash out as NFT" });
  const creatures = await step("the round settles on Solana with the guest's creatures", async () => {
    const outcome = buttons
      .first()
      .or(over.getByText("Nothing left on your pedestals"))
      .or(over.getByText("The round isn't on Solana yet"));
    await expect(outcome).toBeVisible({ timeout: 120_000 });
    const settled = await settledCreatures(chain, room, pilot.seat);
    if (settled.length === 0) throw new Error("The guest had no creature left at the bell");
    await expect(buttons).toHaveCount(settled.length);
    return settled;
  });

  await step("cash out a creature as an NFT", async () => {
    await buttons.first().click();
    const link = over.getByRole("link", { name: /NFT minted/ });
    await expect(link.or(over.getByRole("button", { name: "Try again" }))).toBeVisible({
      timeout: 60_000,
    });
    await expect(link).toBeVisible();
    const signature = /\/tx\/(\w+)/.exec((await link.getAttribute("href")) ?? "")?.[1];
    if (!signature) throw new Error("The mint link has no transaction");
    const minted = await confirmMint(chain, signature, owner, creatures);
    log(`minted ${minted.creature} as ${minted.asset} in ${signature}`);
    Object.assign(recorder.run, minted, { owner: owner.toBase58() });
    await recorder.withoutTrace(() =>
      saveCashout(page, { room, owner: owner.toBase58(), ...minted }),
    );
  });

  await step("the results page shows the round", async () => {
    const title = page.getByRole("heading", { level: 1 });
    const says = page.locator("main");
    const openedAt = Date.now();
    let shown = "";
    await poll(
      `/results/${room} doesn't show a winner`,
      RESULTS_WITHIN_MS,
      async () => {
        await page.goto(`/results/${room}`);
        const text = (await says.innerText()).split("\n").filter(Boolean).slice(0, 3).join(" / ");
        if (text !== shown) log(`results page says: ${(shown = text)}`);
        return (await title.innerText()).endsWith(`wins room ${room}`);
      },
      3_000,
    );
    recorder.run.resultsSec = Number(((Date.now() - openedAt) / 1000).toFixed(1));
  });

  await step("the page logged no errors", async () => {
    expect(recorder.pageErrors).toEqual([]);
  });
}

test("a guest plays a round with bots and cashes out a creature", async ({ page }, testInfo) => {
  const recorder = new Recorder(page, testInfo);
  await recorder.startTrace();
  let status: "passed" | "failed" = "failed";
  try {
    await playGuestRound(page, recorder);
    status = "passed";
  } finally {
    await recorder.finish(status);
    await recorder.feed?.close();
  }
});

test.afterAll(() => console.log(`artifacts: ${ARTIFACTS_DIR}`));
