// Plays offline rounds with the real bot brain (apps/bots/src/brain) in the seats a guest room
// uses, to check whether the simulator's players trade and steal like the shipped bots do.
//
//   pnpm build && node sim/brain_rounds.mjs [rounds]
//
// The brain's own stepper only knows a belt that starts at one end, so this runs both ends. That
// is good enough for totals per round, but not for comparing seats.
import { runHeadlessRound } from "../apps/bots/dist/brain/sim.js";

const rounds = Number(process.argv[2] ?? 200);

// Same crew as playCrew in apps/bots/src/runner/crew.ts: seat 0 is the guest, played here by a
// normal bot, and seats 1 to 3 are a normal, a hard and an easy bot.
const crew = {
  difficulties: ["normal", "normal", "hard", "easy"],
  isBotBySeat: [false, true, true, true],
  guaranteesBySeat: [
    undefined,
    { raidHumanBeforeMs: 75_000, chaseHumanThief: true, contestLegendary: true },
    { chaseHumanThief: true, contestLegendary: true },
    { chaseHumanThief: true },
  ],
  // One 100 ms tick, about the 94 ms measured on devnet.
  viewDelayTicks: 1,
};

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2;
};

for (const beltDirection of ["ltr", "rtl"]) {
  const played = Array.from({ length: rounds }, (_, seed) =>
    runHeadlessRound({ ...crew, seed, beltDirection }),
  );
  const perRound = (pick) => mean(played.map(pick)).toFixed(1);
  console.log(`belt ${beltDirection}, ${rounds} rounds`, {
    buys: perRound((round) => round.buys),
    failedBuys: perRound((round) => round.rejectionsByActionKind.buy ?? 0),
    grabs: perRound((round) => round.grabs),
    steals: perRound((round) => round.steals),
    tags: perRound((round) => round.tags),
    medianNetWorth: Math.round(median(played.flatMap((round) => round.netWorthBySeat))),
  });
}
