import { isSeatOccupied, type RoomAccount } from "sdk";

/**
 * The order in which bases fill up. Creatures start in the middle of the belt and ride to both ends,
 * so the four corners get equal chances and the two middle bases see them first.
 */
export const SEAT_ORDER: readonly number[] = [0, 2, 3, 5, 1, 4];

/** Free seats of a room, best first. Everybody who takes a seat picks it from here. */
export function freeSeats(players: RoomAccount["players"]): number[] {
  return SEAT_ORDER.filter((seat) => !isSeatOccupied(players[seat]!));
}
