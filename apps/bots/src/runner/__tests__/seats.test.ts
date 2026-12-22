import { testSnapshot } from "sdk/testing";
import { ARENA_CONTRACT } from "shared";
import { describe, expect, it } from "vitest";
import { crewRoles } from "../crew.js";
import { SEAT_ORDER, freeSeats } from "../seats.js";

describe("freeSeats", () => {
  const empty = testSnapshot({ seats: 0 }).room!.players;
  const taken = testSnapshot({ seats: 6 }).room!.players;
  const seated = (...seats: number[]) =>
    empty.map((key, seat) => (seats.includes(seat) ? taken[seat]! : key));

  it("fills every corner before the two bases in the middle", () => {
    const middleX = ARENA_CONTRACT.widthPx / 2;
    const offCenter = (seat: number) => Math.abs(ARENA_CONTRACT.bases[seat]!.spawn.x - middleX);
    const corners = SEAT_ORDER.slice(0, 4).map(offCenter);
    const middle = SEAT_ORDER.slice(4).map(offCenter);
    expect(Math.min(...corners)).toBeGreaterThan(Math.max(...middle));
    expect([...SEAT_ORDER].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("skips the seats that are taken", () => {
    expect(freeSeats(empty)).toEqual([0, 2, 3, 5, 1, 4]);
    expect(freeSeats(seated(0, 3))).toEqual([2, 5, 1, 4]);
    expect(freeSeats(taken)).toEqual([]);
  });
});

describe("crewRoles", () => {
  it("gives every bot each role in turn, whatever order the crew comes in", () => {
    const rooms = [70, 71, 72].map((roomId) => crewRoles(roomId, [5, 2, 3]));
    for (const seat of [2, 3, 5]) {
      expect(rooms.map((roles) => roles.get(seat)).sort()).toEqual([0, 1, 2]);
    }
    expect(crewRoles(70, [2, 3, 5])).toEqual(rooms[0]);
  });
});
