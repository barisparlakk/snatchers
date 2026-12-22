import { beltItemPosition, stolenFromSeat, type CreatureRec, type RoomSnapshot } from "sdk";
import {
  ARENA_CONTRACT,
  CASH_SCALE,
  MUTATION_BY_ID,
  RARITY_ID,
  SPECIES_BY_ID,
  calcCreatureBankValueMilli,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import type { GameFxEvent } from "../fx/events";

export function speciesName(creature: Pick<CreatureRec, "species">): string {
  return SPECIES_BY_ID[creature.species as SpeciesId].name;
}

/** The name players see, with the mutation in front: "Diamond Snorklet". */
export function creatureName(creature: Pick<CreatureRec, "species" | "mutation">): string {
  const mutation = MUTATION_BY_ID[creature.mutation as MutationId];
  const species = speciesName(creature);
  return creature.mutation === 0 || !mutation ? species : `${mutation.name} ${species}`;
}

/** What the bank pays, exactly as the program and the results count it. */
export function bankValueMilli(creature: CreatureRec): number {
  return calcCreatureBankValueMilli(
    creature.species as SpeciesId,
    creature.rarity as RarityId,
    creature.mutation as MutationId,
  );
}

/** Whole cash, as printed on tags. Only for showing one creature: sums need the exact value. */
export function bankValue(creature: CreatureRec): number {
  return Math.trunc(bankValueMilli(creature) / CASH_SCALE);
}

function incomePerSec(snapshot: RoomSnapshot, seat: number): number {
  const pedestals = snapshot.bases.get(seat)?.state.pedestals ?? [];
  return pedestals.reduce((sum, item) => sum + (item?.incomeMilli ?? 0), 0) / CASH_SCALE;
}

function occupiedPedestals(snapshot: RoomSnapshot, seat: number) {
  const pedestals = snapshot.bases.get(seat)?.state.pedestals ?? [];
  return pedestals.flatMap((item, index) =>
    item ? [ARENA_CONTRACT.bases[seat]!.pedestals[index]!.px] : [],
  );
}

/** What happened between two snapshots, as effect and sound events for the local player. */
export function roundEvents(
  previous: RoomSnapshot,
  next: RoomSnapshot,
  localSeat: number | null,
  slot: number,
): GameFxEvent[] {
  const events: GameFxEvent[] = [];
  if (!previous.room || !next.room) return events;

  const knownIds = new Set(previous.room.conveyor.map((item) => item?.creature.id.toString()));
  for (const item of next.room.conveyor) {
    if (!item || item.creature.rarity !== RARITY_ID.LEGENDARY) continue;
    if (knownIds.has(item.creature.id.toString())) continue;
    const at = beltItemPosition(item, slot, next.room.msPerSlot);
    if (!at) continue;
    events.push({
      type: "legendarySpawn",
      xPx: at.x,
      yPx: at.y,
      speciesName: speciesName(item.creature),
    });
  }

  for (const [seat, { state }] of next.players) {
    const before = previous.players.get(seat)?.state;
    if (!before) continue;
    const position = { x: state.x, y: state.y };
    const victim = stolenFromSeat(state);
    const victimBefore = stolenFromSeat(before);
    if (localSeat !== null && victim === localSeat && state.carrying) {
      const moved = before.x !== state.x || before.y !== state.y;
      if (victimBefore !== localSeat || moved) {
        events.push({
          type: "robbed",
          thiefSeat: seat,
          thiefPosPx: position,
          value: bankValue(state.carrying.creature),
        });
      }
    }
    if (victimBefore === null || state.carrying) continue;

    // The stolen creature left the thief's hands: a tag, a drop or a completed steal.
    if (victimBefore === localSeat) events.push({ type: "robberyEnded" });
    const tagged = state.stunnedUntilSlot.gt(before.stunnedUntilSlot);
    if (tagged && (seat === localSeat || victimBefore === localSeat)) {
      events.push({
        type: "tagged",
        role: seat === localSeat ? "thief" : "tagger",
        xPx: state.x,
        yPx: state.y,
        returnToPx:
          ARENA_CONTRACT.bases[victimBefore]?.pedestals[before.carrying!.fromPedestal]?.px,
      });
    }
  }

  for (const [seat, { state }] of next.bases) {
    const before = previous.bases.get(seat)?.state;
    if (before && state.lockUntilSlot.gt(before.lockUntilSlot)) {
      events.push({ type: "lockStarted", seat });
    }
  }

  if (next.room.tick.gt(previous.room.tick)) {
    for (const seat of next.bases.keys()) {
      const amount = Math.round(incomePerSec(next, seat));
      if (amount <= 0) continue;
      events.push({
        type: "incomeTick",
        seat,
        amount,
        pedestalPositionsPx: occupiedPedestals(next, seat),
      });
    }
  }
  return events;
}
