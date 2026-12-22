import { appendFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import {
  beltItemPosition,
  stolenFromSeat,
  type RoomSnapshot,
  type RoundFeed,
} from "../../packages/sdk/dist/index.js";
import { creatureLabel } from "./chain.ts";

/** One JSON line per event, each with the epoch time in ms. */
export class FilmLog {
  readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  readonly add = (what: string, data: Record<string, unknown> = {}, at = Date.now()): void => {
    appendFileSync(this.path, `${JSON.stringify({ at, what, ...data })}\n`);
    if (!what.startsWith("rival")) console.log(new Date(at).toISOString().slice(11, 23), what, JSON.stringify(data));
  };

  /** Notes when each banner, stamp and toast appears on screen, and what it says. */
  async watchScreen(page: Page): Promise<void> {
    await page.exposeFunction("filmNote", (at: number, id: string, text: string, href?: string) =>
      this.add(`screen:${id}`, { text, ...(href ? { href } : {}) }, at),
    );
    await page.evaluate(() => {
      const note = (globalThis as unknown as { filmNote: (...args: unknown[]) => void }).filmNote;
      const shown = new Map<string, string>();
      setInterval(() => {
        const now = new Map<string, string>();
        for (const node of document.querySelectorAll<HTMLElement>(
          '[data-testid^="fx-"], [data-testid="hud-toast-stack"] > *',
        )) {
          const id = node.dataset.testid ?? "toast";
          const text = node.innerText.replaceAll(/\s+/g, " ").trim();
          if (!text || id === "fx-explorer-link") continue;
          now.set(`${id}|${text}`, id);
          if (!shown.has(`${id}|${text}`)) {
            const link = node.querySelector<HTMLAnchorElement>("a[href]");
            note(Date.now(), id, text, link?.href);
          }
        }
        shown.clear();
        for (const [key, id] of now) shown.set(key, id);
      }, 50);
    });
  }

  /** Notes what changes in the room, for every seat. */
  watchRoom(feed: RoundFeed, seat: number): void {
    let last: RoomSnapshot = feed.snapshot;
    feed.onUpdate(() => {
      const next = feed.snapshot;
      const me = next.players.get(seat)?.state;
      const known = new Set(last.room?.conveyor.map((item) => item?.creature.id.toString()));
      for (const item of next.room?.conveyor ?? []) {
        if (!item || known.has(item.creature.id.toString())) continue;
        const at = beltItemPosition(item, feed.clock.now(), next.room!.msPerSlot);
        this.add(item.creature.rarity >= 2 ? "spawn" : "rival spawn", {
          creature: creatureLabel(item.creature),
          price: item.creature.price,
          x: at?.x,
          me: me && [me.x, me.y],
        });
      }
      for (const [index, { state }] of next.players) {
        const before = last.players.get(index)?.state;
        if (!before) continue;
        const who = index === seat ? "me" : "rival";
        if (!before.carrying && state.carrying) {
          this.add(`${who} takes`, {
            seat: index,
            creature: creatureLabel(state.carrying.creature),
            from: stolenFromSeat(state) ?? "belt",
            at: [state.x, state.y],
          });
        } else if (before.carrying && !state.carrying) {
          this.add(`${who} ends carrying`, {
            seat: index,
            creature: creatureLabel(before.carrying.creature),
            from: stolenFromSeat(before) ?? "belt",
            tagged: state.stunnedUntilSlot.gt(before.stunnedUntilSlot),
            at: [state.x, state.y],
          });
        }
      }
      for (const [index, { state }] of next.bases) {
        const before = last.bases.get(index)?.state;
        if (before && state.lockUntilSlot.gt(before.lockUntilSlot)) {
          this.add("lock", { seat: index, opensAt: Math.round(Date.now() + feed.clock.msUntil(state.lockUntilSlot.toNumber())) });
        }
      }
      last = next;
    });
  }
}
