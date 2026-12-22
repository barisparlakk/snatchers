import type { PublicKey } from "@solana/web3.js";
import { SNATCHERS_PROGRAM_ID } from "./constants.js";
import { getSnatchersCoder } from "./idl/index.js";

/** A completed steal. The program emits it in the `deposit` transaction. */
export interface CreatureStolenEvent {
  room: PublicKey;
  creatureId: bigint;
  fromBase: number;
  toBase: number;
  thief: PublicKey;
  victim: PublicKey;
  stealCount: number;
  /**
   * The deposit also commits both bases to L1, so there is an L1 transaction to link to. False
   * once either base has used its 10 free commits; the steal then reaches L1 at settlement.
   */
  committed: boolean;
}

const INVOKE_RE = /^Program (\w{32,44}) invoke \[\d+\]$/;
const EXIT_RE = /^Program (\w{32,44}) (success|failed)/;
const DATA_PREFIX = "Program data: ";

/**
 * Reads the `CreatureStolen` events out of transaction logs (`onLogs`, or `getTransaction`).
 * Only data logged by the Snatchers program itself counts, so a CPI can't fake an event.
 */
export function parseCreatureStolen(
  logs: readonly string[],
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): CreatureStolenEvent[] {
  const id = programId.toBase58();
  const stack: string[] = [];
  const events: CreatureStolenEvent[] = [];
  for (const line of logs) {
    const invoked = INVOKE_RE.exec(line)?.[1];
    if (invoked) {
      stack.push(invoked);
    } else if (EXIT_RE.test(line)) {
      stack.pop();
    } else if (line.startsWith(DATA_PREFIX) && stack.at(-1) === id) {
      const event = getSnatchersCoder().events.decode(line.slice(DATA_PREFIX.length));
      if (event?.name !== "creatureStolen") continue;
      const data = event.data as unknown as Omit<CreatureStolenEvent, "creatureId"> & {
        creatureId: { toString(): string };
      };
      events.push({ ...data, creatureId: BigInt(data.creatureId.toString()) });
    }
  }
  return events;
}
