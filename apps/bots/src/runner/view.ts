import {
  beltItemPosition,
  getCarryKindName,
  type CreatureRec,
  type PlayerStateAccount,
  type RoomSnapshot,
} from "sdk";
import {
  ARENA_CONTRACT,
  CASH_SCALE,
  CONVEYOR_RIDE_DURATION_MS,
  calcCreatureBankValue,
  msToSlots,
  type MutationId,
  type PointPx,
  type RarityId,
  type SpeciesId,
} from "shared";
import type {
  ActionReach,
  BaseView,
  BeltItemView,
  CarriedCreature,
  CreatureView,
  PlayerView,
  WorldView,
} from "../brain/index.js";

/** Creature ids are unique within a room in their low 32 bits, which is what the brain uses. */
export function shortCreatureId(id: { toString(base: 10): string }): number {
  return Number(BigInt(id.toString(10)) & 0xffff_ffffn);
}

function creatureView(creature: CreatureRec): CreatureView {
  const species = creature.species as SpeciesId;
  const rarity = creature.rarity as RarityId;
  const mutation = creature.mutation as MutationId;
  return {
    id: shortCreatureId(creature.id),
    species,
    rarity,
    mutation,
    incomePerSec: creature.incomeMilli / CASH_SCALE,
    bankValue: calcCreatureBankValue(species, rarity, mutation),
  };
}

function carriedCreature(state: PlayerStateAccount): CarriedCreature | null {
  const { carrying } = state;
  if (!carrying) return null;
  const { id, ...creature } = creatureView(carrying.creature);
  return {
    ...creature,
    creatureId: id,
    kind: getCarryKindName(carrying.kind),
    fromSeat: carrying.fromBase,
    fromPedestal: carrying.fromPedestal,
    price: carrying.creature.price,
  };
}

/**
 * Translates a live room into what one bot's brain sees. `position` is where the bot has already
 * walked to, which is a few steps ahead of its confirmed account. `botSeats` names the seats played
 * by bots that joined like ordinary players, which the chain can't tell from humans.
 */
export function toWorldView(
  snapshot: RoomSnapshot,
  seat: number,
  slot: number,
  position: PointPx,
  botSeats: ReadonlySet<number> = new Set(),
  reach?: ActionReach,
): WorldView {
  const { room } = snapshot;
  const me = snapshot.players.get(seat)?.state;
  if (!room || !me) throw new Error(`Seat ${seat} is not in this round`);
  const { msPerSlot } = room;
  const rideSlots = msToSlots(CONVEYOR_RIDE_DURATION_MS, msPerSlot);
  const { lengthPx } = ARENA_CONTRACT.belt;

  const belt: BeltItemView[] = room.conveyor.flatMap((item, beltSlot) => {
    const at = item && beltItemPosition(item, slot, msPerSlot);
    if (!at) return [];
    const { id, ...creature } = creatureView(item.creature);
    const remainingPx = item.fromRight ? item.position : lengthPx - item.position;
    return [
      {
        ...creature,
        id,
        beltSlot,
        position: at,
        direction: item.fromRight ? "rtl" : "ltr",
        price: item.creature.price,
        expiresAtSlot: item.spawnSlot.toNumber() + Math.ceil((remainingPx / lengthPx) * rideSlots),
      } satisfies BeltItemView,
    ];
  });

  const players: PlayerView[] = [...snapshot.players.values()].map(({ seatIndex, state }) => ({
    seat: seatIndex,
    position: { x: state.x, y: state.y },
    carrying: carriedCreature(state),
    isBot: state.isBot || botSeats.has(seatIndex),
    active: true,
    stunnedUntilSlot: state.stunnedUntilSlot.toNumber(),
  }));

  const bases: BaseView[] = ARENA_CONTRACT.bases.map(({ index, pedestals }) => {
    const base = snapshot.bases.get(index)?.state;
    if (!base) {
      const empty = pedestals.map(() => null);
      return {
        seat: index,
        pedestals: empty,
        lockUntilSlot: 0,
        lockReadySlot: 0,
        insuredUntilSlot: pedestals.map(() => 0),
        active: false,
      };
    }
    return {
      seat: index,
      pedestals: base.pedestals.map((creature) => creature && creatureView(creature)),
      lockUntilSlot: base.lockUntilSlot.toNumber(),
      lockReadySlot: base.lockReadySlot.toNumber(),
      insuredUntilSlot: base.insuredUntilSlot.map((until) => until.toNumber()),
      reservedPedestals: base.reservedPedestals,
      active: true,
    };
  });

  return {
    slot,
    msPerSlot,
    roundStartSlot: room.startSlot.toNumber(),
    roundEndSlot: room.endSlot.toNumber(),
    reach,
    me: {
      seat,
      position,
      carrying: carriedCreature(me),
      cash: Number(me.cash.toString()) / CASH_SCALE,
      stunnedUntilSlot: me.stunnedUntilSlot.toNumber(),
      depositCrossingCreatureId:
        me.depositCrossingCreatureId && shortCreatureId(me.depositCrossingCreatureId),
    },
    players,
    bases,
    belt,
  };
}
