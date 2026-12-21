import type { GameFxEvent } from "@/game/fx/events";

export interface ScriptedBeat {
  readonly atSec: number;
  readonly label: string;
  readonly event: GameFxEvent;
}

export const PLAYTEST_DURATION_SEC = 120;

/** Shape of a real link for the bench only; the transaction does not exist. */
export const SAMPLE_EXPLORER_URL = "https://explorer.solana.com/tx/sample?cluster=devnet";

/** A two-minute round in fast forward that sends every event type at least once. */
export function buildTwoMinutePlaytest(): readonly ScriptedBeat[] {
  const beats: ScriptedBeat[] = [
    { atSec: 0.5, label: "UI click: shift starts", event: { type: "uiClick" } },
    { atSec: 2, label: "Buy Pebblehog off belt", event: { type: "buy" } },
    { atSec: 4, label: "Place on pedestal", event: { type: "place" } },
    { atSec: 6, label: "Grab creature from belt", event: { type: "grab" } },
    { atSec: 8, label: "Place second creature", event: { type: "place" } },
    { atSec: 11, label: "Sell duplicate at bank kiosk", event: { type: "sell" } },
    { atSec: 14, label: "Action rejected (locked door)", event: { type: "actionRejected" } },
    { atSec: 17, label: "Door lock engaged (Crew 1)", event: { type: "lockStarted", seat: 0 } },
    {
      atSec: 22,
      label: "Legendary spawn: Quackazoid",
      event: { type: "legendarySpawn", xPx: 960, yPx: 640, speciesName: "Quackazoid" },
    },
    { atSec: 32, label: "Door lock expiring", event: { type: "lockEnding", seat: 0 } },
    { atSec: 37, label: "Door lock dropped", event: { type: "lockEnded", seat: 0 } },
    {
      atSec: 41,
      label: "Base raided: Cobalt thief enters!",
      event: {
        type: "robbed",
        thiefSeat: 1,
        thiefPosPx: { x: 1480, y: 420 },
        value: 480,
      },
    },
    {
      atSec: 46,
      label: "Thief moving toward rival door",
      event: {
        type: "robbed",
        thiefSeat: 1,
        thiefPosPx: { x: 1680, y: 780 },
        value: 480,
      },
    },
    {
      atSec: 50,
      label: "Tagged! Creature snapped back",
      event: {
        type: "tagged",
        role: "tagger",
        xPx: 1080,
        yPx: 650,
        returnToPx: { x: 740, y: 524 },
      },
    },
    { atSec: 50.2, label: "Robbery cleared", event: { type: "robberyEnded" } },
    { atSec: 57, label: "Grab rival pedestal", event: { type: "grab" } },
    {
      atSec: 63,
      label: "Steal success with a link",
      event: {
        type: "stealSuccess",
        value: 720,
        explorerUrl: SAMPLE_EXPLORER_URL,
      },
    },
    {
      atSec: 72,
      label: "Legendary spawn: Sprinkle Shark",
      event: { type: "legendarySpawn", xPx: 880, yPx: 640, speciesName: "Sprinkle Shark" },
    },
    { atSec: 77, label: "Buy Sprinkle Shark", event: { type: "buy" } },
    { atSec: 80, label: "Place on pedestal", event: { type: "place" } },
    {
      atSec: 85,
      label: "Second raid: Emerald crew!",
      event: {
        type: "robbed",
        thiefSeat: 2,
        thiefPosPx: { x: 320, y: 920 },
        value: 640,
      },
    },
    {
      atSec: 92,
      label: "Tagged as thief: stunned 1.5s",
      event: {
        type: "tagged",
        role: "thief",
        xPx: 860,
        yPx: 680,
        returnToPx: { x: 1180, y: 756 },
      },
    },
    { atSec: 94, label: "Robbery ended", event: { type: "robberyEnded" } },
    {
      atSec: 100,
      label: "Steal success without a link",
      event: { type: "stealSuccess", value: 310 },
    },
    { atSec: 105, label: "Lock engaged for final sprint", event: { type: "lockStarted", seat: 0 } },
    // Last 10 seconds countdown
    { atSec: 110, label: "Shift bell in 10s", event: { type: "bellSoon", secondsLeft: 10 } },
    { atSec: 111, label: "Shift bell in 9s", event: { type: "bellSoon", secondsLeft: 9 } },
    { atSec: 112, label: "Shift bell in 8s", event: { type: "bellSoon", secondsLeft: 8 } },
    { atSec: 113, label: "Shift bell in 7s", event: { type: "bellSoon", secondsLeft: 7 } },
    { atSec: 114, label: "Shift bell in 6s", event: { type: "bellSoon", secondsLeft: 6 } },
    { atSec: 115, label: "Shift bell in 5s", event: { type: "bellSoon", secondsLeft: 5 } },
    { atSec: 116, label: "Shift bell in 4s", event: { type: "bellSoon", secondsLeft: 4 } },
    { atSec: 117, label: "Shift bell in 3s", event: { type: "bellSoon", secondsLeft: 3 } },
    { atSec: 118, label: "Shift bell in 2s", event: { type: "bellSoon", secondsLeft: 2 } },
    { atSec: 119, label: "Shift bell in 1s", event: { type: "bellSoon", secondsLeft: 1 } },
    { atSec: 120, label: "Shift bell: round over!", event: { type: "bell" } },
  ];

  // One income tick a second per crew, spread out like the real thing
  for (let sec = 5; sec < 110; sec += 1) {
    for (let seat = 0; seat < 6; seat += 1) {
      beats.push({
        atSec: sec + seat * 0.16,
        label: "Income tick",
        event: { type: "incomeTick", seat, amount: 18 + seat * 7 },
      });
    }
  }

  beats.sort((a, b) => a.atSec - b.atSec);
  return beats;
}
