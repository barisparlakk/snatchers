/** What a player can do with a creature after the bell. */
export type CreatureActionKind = "cash-out" | "sell-to-bank";

export interface RoundCreature {
  readonly id: string;
  readonly label: string;
}

/**
 * Connects the results page to post-round instructions. The program has none yet, so
 * `getCreatureActions` returns `null` and the page shows no per-creature choice.
 */
export interface CreatureActions {
  readonly supported: readonly CreatureActionKind[];
  readonly creatures: readonly RoundCreature[];
  run(kind: CreatureActionKind, creature: RoundCreature): Promise<void>;
}

export function getCreatureActions(): CreatureActions | null {
  return null;
}

/** True only when there is at least one working action and one creature to use it on. */
export function canChoose(actions: CreatureActions | null): actions is CreatureActions {
  return actions !== null && actions.supported.length > 0 && actions.creatures.length > 0;
}
