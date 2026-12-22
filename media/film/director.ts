import { ARENA_CONTRACT } from "../../packages/shared/dist/index.js";
import { creatureLabel, sleep } from "./chain.ts";
import type { FilmLog } from "./log.ts";
import type { Pilot } from "./pilot.ts";

const LAST_LOCK_MS = 28_500;
const LAST_TRIP_MS = 45_000;
const WALK_PX_PER_MS = 0.2;
/** Long enough for the "Stolen!" tag with its link to be read in one shot. */
const SHOW_STEAL_MS = 6_000;

/** Plays an honest round, and takes the chances that make a good shot. */
export async function playForCamera(pilot: Pilot, log: FilmLog): Promise<void> {
  const robbed = () => pilot.robber !== null;
  let steals = 0;
  while (pilot.msLeft > 0) {
    if (robbed()) {
      log.add("chase starts");
      log.add((await pilot.chase()) ? "chase won" : "chase lost");
      await sleep(1_500);
      continue;
    }
    if (pilot.me.carrying) {
      await pilot.place();
      await sleep(robbed() ? 0 : 2_500);
      continue;
    }
    const left = pilot.msLeft;
    const count = pilot.owned.length;
    if (left < LAST_LOCK_MS && count > 0 && pilot.canLock) await pilot.lockDoor();
    // Two creatures at home are bait enough. The rest of the cash waits for something rare.
    const wanted = pilot.feed.snapshot.room?.conveyor.some(
      (item) => item && item.creature.rarity >= 2 && item.creature.price <= pilot.cash,
    );
    if (left > 14_000 && count < 5 && pilot.cash >= 20 && (count < 2 || wanted)) {
      const until = () => robbed() || pilot.msLeft < 8_000;
      const minPrice = count >= 2 ? 100 : pilot.cash > 100 ? 40 : 0;
      const creature = await pilot.buy({ timeoutMs: 12_000, until, minPrice });
      if (creature && (await pilot.place())) {
        log.add("placed", { creature: creatureLabel(creature) });
        await sleep(robbed() ? 0 : 4_000);
      }
      continue;
    }
    if (left > LAST_TRIP_MS && count < 6) {
      const seat = steals < 2 ? lockedRival(pilot) : null;
      if (seat !== null && (await waitOutLock(pilot, log, seat))) {
        steals += 1;
        continue;
      }
      // Without a steal by now, any open door will do. After one, the belt has more to show.
      if (steals === 0 && left < 170_000) {
        const creature = await pilot.steal({ until: robbed });
        if (creature) {
          steals += 1;
          log.add("stolen", { creature: creatureLabel(creature) });
          await sleep(SHOW_STEAL_MS);
          continue;
        }
      }
    }
    // The belt's middle is where rare creatures appear, and from there every thief can be cut off.
    const { belt } = ARENA_CONTRACT;
    const side = pilot.home.spawn.y < belt.spawnPx.y ? -1 : 1;
    await pilot.walkTo(
      { x: belt.spawnPx.x + 40, y: belt.spawnPx.y + side * 70 },
      { within: 30, until: () => robbed() || (steals < 2 && lockedRival(pilot) !== null) },
    );
    await sleep(120);
  }
}

/** A rival with something to take, whose lock runs out a few seconds after the player gets there. */
function lockedRival(pilot: Pilot): number | null {
  if (pilot.msLeft < LAST_TRIP_MS + 10_000) return null;
  const at = pilot.position();
  for (const [seat, { state }] of pilot.feed.snapshot.bases) {
    if (seat === pilot.seat || !state.pedestals.some(Boolean)) continue;
    const lock = pilot.lockMs(seat);
    const spot = outside(seat);
    const walk = Math.hypot(at.x - spot.x, at.y - spot.y) / WALK_PX_PER_MS;
    if (lock > walk + 4_000 && lock < walk + 13_000) return seat;
  }
  return null;
}

function outside(seat: number) {
  const { door } = ARENA_CONTRACT.bases[seat]!;
  return {
    x: (door.line.x1 + door.line.x2) / 2,
    y: door.line.y1 - door.inwardNormal.y * 62,
  };
}

async function waitOutLock(pilot: Pilot, log: FilmLog, seat: number): Promise<boolean> {
  const until = () => pilot.robber !== null;
  log.add("walks to a locked door", { seat, opensInMs: Math.round(pilot.lockMs(seat)) });
  if (!(await pilot.walkTo(outside(seat), { until }))) return false;
  log.add("waits at the door", { seat, opensInMs: Math.round(pilot.lockMs(seat)) });
  while (pilot.lockMs(seat) > 0) {
    if (until() || !pilot.isRunning) return false;
    await sleep(20);
  }
  log.add("door opens", { seat });
  await sleep(150);
  const creature = await pilot.steal({ seat, until });
  if (!creature) return false;
  log.add("stolen", { creature: creatureLabel(creature), seat, afterLock: true });
  await sleep(SHOW_STEAL_MS);
  return true;
}
