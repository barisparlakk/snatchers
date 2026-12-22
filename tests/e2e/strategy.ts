import { sleep } from "./chain.ts";
import type { Pilot } from "./pilot.ts";

/** A door lock lasts 30 s, so one that starts here still holds at the bell. */
const LAST_LOCK_MS = 29_000;
/** Lock, 30 s, and recharge, 70 s. A lock before this is ready again for the last one. */
const SPARE_LOCK_MS = LAST_LOCK_MS + 105_000;
/** The last moments to leave home for a raid, and for a creature from the belt. */
const LAST_RAID_MS = 48_000;
const LAST_PURCHASE_MS = 14_000;
/** Fewer than this and a single thief can leave the player with nothing. */
const SAFE_COUNT = 3;
/** One of the 6 pedestals stays free: a thief on the run keeps theirs reserved. */
const ROOM_FOR_LOOT = 5;
const CHEAPEST_PRICE = 20;

export interface RoundSummary {
  bought: number;
  stolen: number;
  recovered: number;
  lost: number;
}

/**
 * Plays on until the bell and tries to have something to cash out: chases thieves, replaces what is
 * gone, raids rivals when there is enough at home, and shuts the door for the last half minute.
 */
export async function playUntilBell(pilot: Pilot): Promise<RoundSummary> {
  const summary: RoundSummary = { bought: 0, stolen: 0, recovered: 0, lost: 0 };
  const isRobbed = () => pilot.robber !== null;
  while (pilot.msLeft > 0) {
    if (isRobbed()) {
      if (await pilot.chase()) summary.recovered += 1;
      else summary.lost += 1;
      continue;
    }
    // Whatever interrupted the last trip, a carried creature goes home first.
    if (pilot.me.carrying) {
      await pilot.place();
      continue;
    }
    const count = pilot.owned.length;
    const left = pilot.msLeft;
    if (count > 0 && pilot.canLock && (left < LAST_LOCK_MS || left > SPARE_LOCK_MS)) {
      await pilot.lockDoor();
    }
    if (count < SAFE_COUNT && left > LAST_PURCHASE_MS && pilot.cash >= CHEAPEST_PRICE) {
      const until = () => isRobbed() || pilot.msLeft < LAST_PURCHASE_MS - 6_000;
      const creature = await pilot.buy({ timeoutMs: 15_000, until });
      if (creature && (await pilot.place())) summary.bought += 1;
      continue;
    }
    if (count < ROOM_FOR_LOOT && left > LAST_RAID_MS) {
      const until = () => isRobbed() || pilot.msLeft < LAST_RAID_MS - 12_000;
      if (await pilot.steal({ until })) {
        summary.stolen += 1;
        continue;
      }
    }
    await pilot.walkTo(pilot.home.spawn, { until: isRobbed });
    await sleep(150);
  }
  return summary;
}
