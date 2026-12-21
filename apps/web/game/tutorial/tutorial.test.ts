import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ARENA_CONTRACT, CONVEYOR_SPAWN_INTERVAL_MS, SPECIES, STARTING_CASH } from "shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InputState } from "../input/inputState";
import { resolveGameAction, resolveMoveDirection } from "../input/keymap";
import { KEY_BINDINGS } from "../input/types";
import { DEPOT_COLORS, contrastRatio } from "../render/palette";
import { TouchControls } from "../touch/TouchControls";
import { TOUCH_INTERACT_LABEL, formatKeyCode, getStepCopy } from "./controls";
import { computeHudRegions, computeTutorialCardLayout, rectsOverlap } from "./layout";
import {
  TUTORIAL_STORAGE_KEY,
  TUTORIAL_STORAGE_VERSION,
  markTutorialDismissed,
  readTutorialDismissal,
  replayTutorial,
  shouldShowTutorial,
  type StorageLike,
} from "./storage";
import { placeTargetPointer, resolveTutorialTarget, type TutorialBaseSnapshot } from "./targets";
import {
  DROP_GRACE_MS,
  IDLE_SHRINK_MS,
  MOVE_THRESHOLD_PX,
  STEAL_AUTO_DISMISS_MS,
  TUTORIAL_STEPS,
  createTutorialState,
  isTutorialCardVisible,
  skipTutorial,
  stepTutorial,
  type TutorialObservation,
  type TutorialState,
} from "./tutorialMachine";

// Vitest has no "@/" alias, which TouchControls uses for this one runtime import.
vi.mock("@/game/input/joystick", () => import("../input/joystick"));

const IDLE: TutorialObservation = {
  nowMs: 0,
  distanceMovedPx: 0,
  carrying: null,
  ownedCount: 0,
  stolenCount: 0,
  insideOwnBase: false,
  beingRobbed: false,
  roundRunning: true,
};

/** Feeds observations in order, each one a change on top of the one before. */
function play(...changes: Partial<TutorialObservation>[]): TutorialState {
  return playFrom(createTutorialState(), ...changes);
}

function playFrom(
  state: TutorialState,
  ...changes: Partial<TutorialObservation>[]
): TutorialState {
  let observation = IDLE;
  return changes.reduce<TutorialState>((current, change) => {
    observation = { ...observation, ...change };
    return stepTutorial(current, observation);
  }, state);
}

const MOVED = { distanceMovedPx: MOVE_THRESHOLD_PX } as const;

describe("tutorial steps", () => {
  it("goes move, buy, place, steal and dismisses itself 6 s into steal", () => {
    expect(play({})).toMatchObject({ status: "active", step: "move" });
    expect(play({}, { distanceMovedPx: MOVE_THRESHOLD_PX - 1 }).step).toBe("move");
    expect(play({}, MOVED).step).toBe("buy");
    expect(play({}, MOVED, { carrying: "bought" }).step).toBe("place");

    const placed = [{}, MOVED, { carrying: "bought" }, { carrying: null, ownedCount: 1 }] as const;
    expect(play(...placed)).toMatchObject({ status: "active", step: "steal", announcementId: 4 });
    expect(play(...placed, { nowMs: STEAL_AUTO_DISMISS_MS - 1 }).status).toBe("active");
    expect(play(...placed, { nowMs: STEAL_AUTO_DISMISS_MS }).status).toBe("completed");
  });

  it("finishes as soon as the player carries a stolen creature", () => {
    expect(play({}, { ownedCount: 1 }, { carrying: "stolen" }).status).toBe("completed");
  });

  it("skips ahead for players who do things out of order", () => {
    expect(play({}, { carrying: "bought" }).step).toBe("place");
    expect(play({}, { ownedCount: 1 }).step).toBe("steal");
    expect(play({}, { carrying: "stolen" }).status).toBe("completed");
    expect(play({}, { stolenCount: 1 }).status).toBe("completed");
  });

  it("never goes back a step because a counter dropped", () => {
    expect(play({}, { ownedCount: 1 }, { ownedCount: 0 }).step).toBe("steal");
  });

  it("returns to the belt when the player drops the creature on the way home", () => {
    const carrying = [{}, MOVED, { carrying: "bought" }] as const;
    const justDropped = { carrying: null } as const;

    expect(play(...carrying, justDropped, { nowMs: DROP_GRACE_MS - 1 }).step).toBe("place");
    expect(play(...carrying, justDropped, { nowMs: DROP_GRACE_MS }).step).toBe("buy");
    // The base account may land just after the player account.
    expect(
      play(...carrying, justDropped, { nowMs: DROP_GRACE_MS - 1, ownedCount: 1 }).step,
    ).toBe("steal");
  });

  it("waits through the lobby and measures walking from the start of the round", () => {
    const lobby = play({ roundRunning: false, distanceMovedPx: 500 }, { nowMs: 60_000 });
    expect(lobby.status).toBe("waiting");
    expect(isTutorialCardVisible(lobby)).toBe(false);

    const started = playFrom(lobby, { nowMs: 61_000, distanceMovedPx: 500 });
    expect(started).toMatchObject({ status: "active", step: "move", stepVisibleMs: 0 });
  });

  it("replays mid-round without counting creatures the player already has", () => {
    const now = { ...IDLE, ownedCount: 2, stolenCount: 1 };
    const replay = playFrom(createTutorialState(now), now);
    expect(replay).toMatchObject({ status: "active", step: "move" });
    expect(playFrom(replay, { ...now, ownedCount: 3 }).step).toBe("steal");
    // Lost one for good, then placed a new one.
    expect(playFrom(replay, { ...now, ownedCount: 1 }, { ownedCount: 2 }).step).toBe("steal");
  });
});

describe("tutorial interruptions", () => {
  it("stays skipped", () => {
    const skipped = skipTutorial(play({}));
    expect(isTutorialCardVisible(skipped)).toBe(false);
    expect(playFrom(skipped, MOVED).status).toBe("skipped");
  });

  it("shrinks after 12 s on a step and opens up again on the next one", () => {
    expect(play({}, { nowMs: IDLE_SHRINK_MS - 1 }).compact).toBe(false);
    expect(play({}, { nowMs: IDLE_SHRINK_MS })).toMatchObject({ compact: true, step: "move" });
    expect(play({}, { nowMs: IDLE_SHRINK_MS }, MOVED)).toMatchObject({
      compact: false,
      step: "buy",
    });
  });

  it("steps aside during a robbery and carries on with the time it had left", () => {
    const robbed = [{}, { ownedCount: 1 }, { nowMs: 2_000, beingRobbed: true }] as const;
    expect(isTutorialCardVisible(play(...robbed))).toBe(false);

    const back = [...robbed, { nowMs: 30_000 }, { nowMs: 31_000, beingRobbed: false }] as const;
    expect(play(...back)).toMatchObject({ status: "active", sidelined: false });
    expect(play(...back, { nowMs: 34_999 }).status).toBe("active");
    expect(play(...back, { nowMs: 35_000 }).status).toBe("completed");
  });

  it("ends at the bell for good, even during a robbery", () => {
    expect(play({}, MOVED, { roundRunning: false }).status).toBe("ended");
    expect(play({}, { beingRobbed: true }, { roundRunning: false }).status).toBe("ended");
    expect(play({}, { roundRunning: false }, { roundRunning: true }).status).toBe("ended");
  });
});

describe("tutorial storage", () => {
  beforeEach(() => replayTutorial());

  function memoryStorage(overrides: Partial<StorageLike> = {}): StorageLike {
    const items = new Map<string, string>();
    return {
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => void items.set(key, value),
      removeItem: (key) => void items.delete(key),
      ...overrides,
    };
  }

  /** What a page reload leaves: the browser's storage, but none of the module's memory. */
  async function afterReload() {
    vi.resetModules();
    return import("./storage");
  }

  const blocked = () => {
    throw new Error("SecurityError");
  };

  it.each(["seen", "skipped"] as const)("shows once per browser after being %s", async (status) => {
    const storage = memoryStorage();
    expect(shouldShowTutorial(storage)).toBe(true);
    markTutorialDismissed(status, storage);

    const reloaded = await afterReload();
    expect(reloaded.readTutorialDismissal(storage)).toBe(status);
    expect(reloaded.shouldShowTutorial(storage)).toBe(false);

    reloaded.replayTutorial(storage);
    expect(reloaded.shouldShowTutorial(storage)).toBe(true);
  });

  it("ignores records from another version and damaged ones", () => {
    const storage = memoryStorage();
    for (const raw of [
      JSON.stringify({ version: TUTORIAL_STORAGE_VERSION + 1, status: "seen" }),
      JSON.stringify({ version: TUTORIAL_STORAGE_VERSION, status: "maybe" }),
      "null",
      "{broken",
    ]) {
      storage.setItem(TUTORIAL_STORAGE_KEY, raw);
      expect(readTutorialDismissal(storage)).toBeNull();
    }
  });

  it.each([
    ["blocked", { getItem: blocked, setItem: blocked, removeItem: blocked }],
    ["full", { setItem: blocked }],
  ])("shows once per page load when storage is %s", async (_name, overrides) => {
    const storage = memoryStorage(overrides);
    expect(shouldShowTutorial(storage)).toBe(true);
    markTutorialDismissed("skipped", storage);
    expect(shouldShowTutorial(storage)).toBe(false);

    expect((await afterReload()).shouldShowTutorial(storage)).toBe(true);
  });
});

describe("tutorial copy", () => {
  it("names the keys the game listens to", () => {
    const { control } = getStepCopy("move", "keyboard");
    const { up, left, down, right } = KEY_BINDINGS.move;
    expect(control).toEqual({
      kind: "move-keys",
      keys: [up, left, down, right].map((codes) => formatKeyCode(codes[0])),
    });
    expect([up, left, down, right].map((codes) => resolveMoveDirection(codes[0]))).toEqual([
      "up",
      "left",
      "down",
      "right",
    ]);
    // "Arrow keys work too."
    for (const code of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
      expect(resolveMoveDirection(code)).not.toBeNull();
    }

    const interactCode = KEY_BINDINGS.actions.interact[0];
    expect(resolveGameAction(interactCode)).toBe("interact");
    expect(getStepCopy("buy", "keyboard")).toMatchObject({
      control: { kind: "action-key", key: formatKeyCode(interactCode) },
      line: expect.stringContaining(`press ${formatKeyCode(interactCode)} `),
    });
  });

  it("names the touch button by the label it really has", () => {
    const markup = renderToStaticMarkup(
      createElement(TouchControls, { inputState: new InputState(), forceVisible: true }),
    );
    const interactButton = /<button[^>]*data-action="interact".*?<\/button>/.exec(markup)?.[0];
    expect(interactButton).toContain(`>${TOUCH_INTERACT_LABEL}<`);
    expect(getStepCopy("buy", "touch")).toMatchObject({
      control: { kind: "action-button", label: TOUCH_INTERACT_LABEL },
      line: expect.stringContaining(`tap ${TOUCH_INTERACT_LABEL} `),
    });
  });

  it("offers the interact control on the place step only inside the base, where it cannot drop", () => {
    expect(getStepCopy("place", "keyboard", false).control.kind).toBe("move-keys");
    expect(getStepCopy("place", "keyboard", true).control.kind).toBe("action-key");
    expect(getStepCopy("place", "touch", false).control.kind).toBe("stick");
    expect(getStepCopy("place", "touch", true).control.kind).toBe("action-button");
  });

  it("takes its numbers from the shared config", () => {
    const cheapest = Math.min(...SPECIES.map((species) => species.basePrice));
    expect(getStepCopy("move", "touch").detail).toContain(`${STARTING_CASH} cash`);
    expect(getStepCopy("buy", "touch").detail).toContain(`start at ${cheapest}.`);
    expect(getStepCopy("buy", "touch").detail).toContain(`${CONVEYOR_SPAWN_INTERVAL_MS / 1000} s`);
  });

  it("keeps lines to 12 words and chain talk to one line on the steal step", () => {
    const chainWords = /onchain|solana|wallet|nft|mint|token|crypto|blockchain|transaction/i;
    for (const mode of ["keyboard", "touch"] as const) {
      for (const inside of [false, true]) {
        for (const step of TUTORIAL_STEPS) {
          const { line, detail, hint } = getStepCopy(step, mode, inside);
          for (const text of [line, detail, hint]) {
            expect(text.split(/\s+/).length, text).toBeLessThanOrEqual(12);
          }
          const chainLines = [line, detail, hint].filter((text) => chainWords.test(text));
          expect(chainLines).toHaveLength(step === "steal" ? 1 : 0);
        }
      }
    }
  });
});

describe("tutorial targets", () => {
  const bases = (
    changes: Record<number, Partial<TutorialBaseSnapshot>> = {},
  ): TutorialBaseSnapshot[] =>
    ARENA_CONTRACT.bases.map(({ index }) => ({
      baseIndex: index,
      active: true,
      locked: false,
      occupiedPedestals: [0],
      ...changes[index],
    }));
  const doorOf = (index: number) => {
    const { x1, x2, y1, y2 } = ARENA_CONTRACT.bases[index].door.line;
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  };
  const { belt } = ARENA_CONTRACT;

  it("points at nothing while the player learns to move", () => {
    const world = { playerPx: { x: 0, y: 0 }, localBaseIndex: 0, bases: bases() };
    expect(resolveTutorialTarget("move", world)).toBeNull();
  });

  it("points at the nearest spot on the belt", () => {
    const at = (x: number) =>
      resolveTutorialTarget("buy", { playerPx: { x, y: 900 }, localBaseIndex: 0, bases: [] });
    const middle = (belt.startPx.x + belt.endPx.x) / 2;
    expect(at(middle)).toMatchObject({ kind: "belt", x: middle, y: belt.spawnPx.y });
    expect(at(0)?.x).toBe(Math.min(belt.startPx.x, belt.endPx.x));
    expect(at(9_999)?.x).toBe(Math.max(belt.startPx.x, belt.endPx.x));
  });

  it("points at the nearest free pedestal, or the kiosk when all are full", () => {
    const own = ARENA_CONTRACT.bases[0];
    const target = (occupiedPedestals: number[]) =>
      resolveTutorialTarget("place", {
        playerPx: own.pedestals[2].px,
        localBaseIndex: 0,
        bases: bases({ 0: { occupiedPedestals } }),
      });
    expect(target([])).toMatchObject(own.pedestals[2].px);
    const next = target([2]);
    expect(own.pedestals.filter((p) => p.index !== 2).map((p) => p.px)).toContainEqual({
      x: next?.x,
      y: next?.y,
    });
    expect(target(own.pedestals.map((p) => p.index))).toMatchObject(own.kiosk);
  });

  it("points at the nearest rival base that is open and has something to take", () => {
    const target = (changes: Record<number, Partial<TutorialBaseSnapshot>>) =>
      resolveTutorialTarget("steal", {
        playerPx: doorOf(1),
        localBaseIndex: 0,
        bases: bases(changes),
      });
    expect(target({})).toMatchObject({ kind: "rival-base", ...doorOf(1) });
    for (const closed of [{ locked: true }, { active: false }, { occupiedPedestals: [] }]) {
      expect(target({ 1: closed })).toMatchObject(doorOf(2));
    }
    const allLocked = { locked: true };
    expect(target({ 1: allLocked, 2: allLocked, 3: allLocked, 4: allLocked, 5: allLocked })).toBeNull();
    expect(
      resolveTutorialTarget("steal", { playerPx: doorOf(1), localBaseIndex: 0, bases: [] }),
    ).toBeNull();
  });

  it("points at the loot once inside a rival base", () => {
    const rival = ARENA_CONTRACT.bases[1];
    expect(
      resolveTutorialTarget("steal", {
        playerPx: { x: rival.interiorPxRect.x + 1, y: rival.interiorPxRect.y + 1 },
        localBaseIndex: 0,
        bases: bases({ 1: { occupiedPedestals: [3] } }),
      }),
    ).toMatchObject(rival.pedestals.find((p) => p.index === 3)!.px);
  });
});

const VIEWPORTS = [
  [1280, 800],
  [844, 390],
  [375, 667],
] as const;

describe("tutorial pointer placement", () => {
  it("marks a target in clear view and follows it exactly", () => {
    expect(placeTargetPointer({ x: 700, y: 420.5 }, 1280, 800, [])).toEqual({
      mode: "marker",
      x: 700,
      y: 420.5,
      angleRad: Math.PI / 2,
    });
  });

  it("turns into an arrow at the rim for targets out of view", () => {
    const right = placeTargetPointer({ x: 5_000, y: 400 }, 1280, 800, []);
    expect(right).toMatchObject({ mode: "edge", y: 400, angleRad: 0 });
    expect(right!.x).toBeGreaterThan(1_200);
    expect(right!.x).toBeLessThan(1_280);

    const up = placeTargetPointer({ x: 640, y: 390, onScreen: false }, 1280, 800, []);
    expect(up).toMatchObject({ mode: "edge", x: 640, angleRad: -Math.PI / 2 });
    expect(up!.y).toBeLessThan(40);
  });

  it("hides when the target cannot be projected", () => {
    expect(placeTargetPointer(null, 1280, 800, [])).toBeNull();
    expect(placeTargetPointer({ x: NaN, y: 0 }, 1280, 800, [])).toBeNull();
  });

  it.each(VIEWPORTS)("never lands on the HUD or the card at %ix%i", (w, h) => {
    const obstacles = [
      computeTutorialCardLayout(w, h, false).rect,
      ...computeHudRegions(w, h, true)
        .filter((region) => region.drawn)
        .map((region) => region.rect),
    ];
    for (let x = -w; x <= 2 * w; x += w / 8) {
      for (let y = -h; y <= 2 * h; y += h / 8) {
        const placed = placeTargetPointer({ x, y }, w, h, obstacles);
        if (!placed) continue;
        const point = { x: placed.x, y: placed.y - 1, w: 1, h: 1 };
        expect(obstacles.some((obstacle) => rectsOverlap(point, obstacle))).toBe(false);
      }
    }
  });
});

describe("tutorial card layout", () => {
  for (const [w, h] of VIEWPORTS) {
    for (const compact of [false, true]) {
      it.each([true, false])(
        `clears the HUD, player and touch controls at ${w}x${h}, compact ${compact}, touch %s`,
        (touch) => {
          const { rect } = computeTutorialCardLayout(w, h, compact);
          expect(rect.x).toBeGreaterThanOrEqual(8);
          expect(rect.x + rect.w).toBeLessThanOrEqual(w - 8);
          const hits = computeHudRegions(w, h, touch).filter((r) => rectsOverlap(rect, r.rect));
          expect(hits).toEqual([]);
        },
      );
    }
  }

  it.each([
    [360, 640],
    [390, 844],
    [430, 932],
    [768, 1024],
    [932, 430],
    [1024, 768],
    [1440, 900],
    [1920, 1080],
  ])("also clears the HUD panels at %ix%i", (w, h) => {
    const { rect } = computeTutorialCardLayout(w, h, false);
    const hits = computeHudRegions(w, h, false)
      .filter((region) => region.drawn && rectsOverlap(rect, region.rect))
      .map((region) => region.id);
    expect(hits).toEqual([]);
  });

  it("uses text colours that reach AA on the tag, caps and button", () => {
    const { tagInkHex, tagStampHex, tagPaperHex, chalkHex, inkHex, sodiumHex } = DEPOT_COLORS;
    for (const [text, background] of [
      [tagInkHex, tagPaperHex],
      [tagStampHex, tagPaperHex],
      [chalkHex, inkHex],
      [inkHex, sodiumHex],
    ]) {
      expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
