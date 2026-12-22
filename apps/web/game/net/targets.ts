import { beltItemPosition, getCarryKindName, stolenFromSeat, type RoomSnapshot } from "sdk";
import { ARENA_CONTRACT, TAG_RANGE_PX, isInsideBase, type PointPx } from "shared";

/** A little inside the program's range, because the player's own steps arrive a moment later. */
export const REACH_PX = TAG_RANGE_PX - 3;

export type InteractTarget =
  | { readonly kind: "buy"; readonly beltSlot: number; readonly creatureId: string }
  | { readonly kind: "grab"; readonly seat: number; readonly pedestalIdx: number }
  | { readonly kind: "sell"; readonly pedestalIdx: number }
  | { readonly kind: "place"; readonly pedestalIdx: number }
  | { readonly kind: "deposit" }
  | { readonly kind: "drop" }
  /** Nothing to do here. `reason` is shown to the player. */
  | { readonly kind: "none"; readonly reason: string };

const distance = (a: PointPx, b: PointPx) => Math.hypot(a.x - b.x, a.y - b.y);

/** What the interact key does for a player standing at `at`. */
export function interactTarget(
  snapshot: RoomSnapshot,
  seat: number,
  at: PointPx,
  slot: number,
): InteractTarget {
  const me = snapshot.players.get(seat)?.state;
  const own = snapshot.bases.get(seat)?.state;
  const { room } = snapshot;
  if (!me || !own || !room) return { kind: "none", reason: "The round is still loading" };
  const inside = ARENA_CONTRACT.bases.find((base) => isInsideBase(at, base));

  if (me.carrying) {
    if (!inside) return { kind: "drop" };
    if (inside.index !== seat) return { kind: "none", reason: "Your hands are full. Run home!" };
    if (getCarryKindName(me.carrying.kind) === "stolen") return { kind: "deposit" };
    const pedestalIdx = freePedestal(snapshot, seat, at);
    if (pedestalIdx === null) return { kind: "none", reason: "No free pedestal. Sell one first" };
    return { kind: "place", pedestalIdx };
  }

  if (inside && inside.index !== seat) {
    const theirs = snapshot.bases.get(inside.index)?.state.pedestals ?? [];
    const reachable = theirs.flatMap((item, index) =>
      item && distance(at, inside.pedestals[index]!.px) <= REACH_PX ? [index] : [],
    );
    if (reachable.length === 0) return { kind: "none", reason: "Stand next to a creature" };
    return {
      kind: "grab",
      seat: inside.index,
      pedestalIdx: nearestPedestal(inside.index, reachable, at),
    };
  }

  if (inside) {
    const filled = own.pedestals.flatMap((item, index) => (item ? [index] : []));
    if (filled.length === 0 || distance(at, inside.kiosk) > REACH_PX * 1.5) {
      return { kind: "none", reason: "Sell creatures at the bank kiosk" };
    }
    // The kiosk takes the creature that earns the least.
    const weakest = filled.reduce((a, b) =>
      own.pedestals[b]!.incomeMilli < own.pedestals[a]!.incomeMilli ? b : a,
    );
    return { kind: "sell", pedestalIdx: weakest };
  }

  let best: { beltSlot: number; creatureId: string; px: number } | null = null;
  for (const [beltSlot, item] of room.conveyor.entries()) {
    const position = item && beltItemPosition(item, slot, room.msPerSlot);
    if (!position) continue;
    const px = distance(at, position);
    if (px > REACH_PX || (best && best.px <= px)) continue;
    best = { beltSlot, creatureId: item.creature.id.toString(), px };
  }
  if (!best) return { kind: "none", reason: "Walk up to a creature on the belt" };
  return { kind: "buy", beltSlot: best.beltSlot, creatureId: best.creatureId };
}

/** The nearest own pedestal that can take a creature, or null when all are full or reserved. */
export function freePedestal(snapshot: RoomSnapshot, seat: number, at: PointPx): number | null {
  const own = snapshot.bases.get(seat)?.state;
  const free = (own?.pedestals ?? []).flatMap((item, index) =>
    item === null && !(own!.reservedPedestals & (1 << index)) ? [index] : [],
  );
  return free.length > 0 ? nearestPedestal(seat, free, at) : null;
}

function nearestPedestal(seat: number, indexes: readonly number[], at: PointPx): number {
  const { pedestals } = ARENA_CONTRACT.bases[seat]!;
  return indexes.reduce((a, b) =>
    distance(at, pedestals[b]!.px) < distance(at, pedestals[a]!.px) ? b : a,
  );
}

/** Seat of the closest thief in reach who carries one of this player's creatures. */
export function tagTarget(snapshot: RoomSnapshot, seat: number, at: PointPx): number | null {
  let best: { seat: number; px: number } | null = null;
  for (const { seatIndex, state } of snapshot.players.values()) {
    if (stolenFromSeat(state) !== seat) continue;
    const px = distance(at, state);
    if (px <= TAG_RANGE_PX && (!best || px < best.px)) best = { seat: seatIndex, px };
  }
  return best?.seat ?? null;
}

/** The nearest own creature without insurance, or null. Works only inside the own base. */
export function insuranceTarget(
  snapshot: RoomSnapshot,
  seat: number,
  at: PointPx,
  slot: number,
): number | null {
  const base = snapshot.bases.get(seat)?.state;
  if (!base || !isInsideBase(at, ARENA_CONTRACT.bases[seat]!)) return null;
  const open = base.pedestals.flatMap((item, index) =>
    item && base.insuredUntilSlot[index]!.toNumber() <= slot ? [index] : [],
  );
  return open.length > 0 ? nearestPedestal(seat, open, at) : null;
}
