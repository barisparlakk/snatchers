import { CONVEYOR_SPAWN_INTERVAL_MS, SPECIES, STARTING_CASH } from "shared";
import { KEY_BINDINGS } from "../input/types";
import { TUTORIAL_STEPS, type TutorialStep } from "./tutorialMachine";

export type TutorialInputMode = "keyboard" | "touch";

export type TutorialControl =
  /** Up, left, down, right. */
  | { readonly kind: "move-keys"; readonly keys: readonly [string, string, string, string] }
  | { readonly kind: "action-key"; readonly key: string }
  | { readonly kind: "stick" }
  | { readonly kind: "action-button"; readonly label: string };

export interface TutorialStepCopy {
  readonly title: string;
  readonly control: TutorialControl;
  readonly line: string;
  readonly detail: string;
  /** One-line version for the shrunken card, read next to the control. */
  readonly hint: string;
  readonly announcement: string;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  Escape: "Esc",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

/** Short key cap label for a `KeyboardEvent.code`. */
export function formatKeyCode(code: string): string {
  return KEY_NAMES[code] ?? code.replace(/^(Key|Digit)/, "");
}

/** Same word as the interact button in `touch/TouchControls.tsx`; a test compares the two. */
export const TOUCH_INTERACT_LABEL = "Grab";

const MOVE_KEYS = [
  formatKeyCode(KEY_BINDINGS.move.up[0]),
  formatKeyCode(KEY_BINDINGS.move.left[0]),
  formatKeyCode(KEY_BINDINGS.move.down[0]),
  formatKeyCode(KEY_BINDINGS.move.right[0]),
] as const;

const INTERACT_KEY = formatKeyCode(KEY_BINDINGS.actions.interact[0]);

const CHEAPEST_PRICE = Math.min(...SPECIES.map((species) => species.basePrice));
const SPAWN_SECONDS = Math.round(CONVEYOR_SPAWN_INTERVAL_MS / 1000);

export function getStepCopy(
  step: TutorialStep,
  inputMode: TutorialInputMode,
  insideOwnBase = false,
): TutorialStepCopy {
  const touch = inputMode === "touch";
  const move: TutorialControl = touch ? { kind: "stick" } : { kind: "move-keys", keys: MOVE_KEYS };
  const interact: TutorialControl = touch
    ? { kind: "action-button", label: TOUCH_INTERACT_LABEL }
    : { kind: "action-key", key: INTERACT_KEY };
  const button = touch ? TOUCH_INTERACT_LABEL : INTERACT_KEY;
  const press = touch ? `tap ${button}` : `press ${button}`;
  const Press = touch ? `Tap ${button}` : `Press ${button}`;

  const announce = (title: string, text: string) =>
    `Step ${TUTORIAL_STEPS.indexOf(step) + 1} of ${TUTORIAL_STEPS.length}, ${title}. ${text}`;

  switch (step) {
    case "move": {
      const line = touch ? "Drag on the left to walk around." : "Walk around the yard.";
      const cash = `You start with ${STARTING_CASH} cash.`;
      return {
        title: "Move",
        control: move,
        line,
        detail: touch ? cash : `Arrow keys work too. ${cash}`,
        hint: touch ? "Drag to walk." : "Walk around.",
        announcement: announce(
          "Move",
          touch ? line : `Use ${MOVE_KEYS.join(", ")} or the arrow keys to walk around the yard.`,
        ),
      };
    }
    case "buy": {
      const line = `Walk to the belt and ${press} to buy a creature.`;
      return {
        title: "Buy",
        control: interact,
        line,
        detail: `Prices start at ${CHEAPEST_PRICE}. A new one drops every ${SPAWN_SECONDS} s.`,
        hint: "Buy at the belt.",
        announcement: announce("Buy", line),
      };
    }
    case "place": {
      const line = "Carry it home and put it on a pedestal.";
      const drop = `Cross your line to place it. ${button} drops it.`;
      const announcement = announce("Place", `${line} ${drop}`);
      // Interacting on the way home drops the creature, so the button only shows once inside.
      return insideOwnBase
        ? {
            title: "Place",
            control: interact,
            line: `${Press} next to a free pedestal.`,
            detail: "Every creature you place earns cash each second.",
            hint: "Place it.",
            announcement,
          }
        : { title: "Place", control: move, line, detail: drop, hint: "Carry it home.", announcement };
    }
    case "steal": {
      const line = "Now take someone else's. Get it home and it's yours.";
      const detail = "Ownership changes onchain when you cross your own line.";
      return {
        title: "Steal",
        control: interact,
        line,
        detail,
        hint: "Steal one.",
        announcement: announce("Steal", `${line} ${detail}`),
      };
    }
  }
}
