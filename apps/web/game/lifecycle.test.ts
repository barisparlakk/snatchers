import { describe, expect, it, vi } from "vitest";
import {
  attachContainerResize,
  attachVisibilityPause,
  type PauseableGame,
  type ResizableWindow,
  type VisibilityDocument,
} from "./lifecycle";
import { SCENE_KEYS } from "./types";

function createFakeGame(): PauseableGame & { pauseCalls: number; resumeCalls: number } {
  const game = {
    isPaused: false,
    pauseCalls: 0,
    resumeCalls: 0,
    pause() {
      game.isPaused = true;
      game.pauseCalls += 1;
    },
    resume() {
      game.isPaused = false;
      game.resumeCalls += 1;
    },
  };
  return game;
}

function createFakeDocument(initiallyHidden = false): VisibilityDocument & {
  setHidden(hidden: boolean): void;
  listenerCount(): number;
} {
  let hidden = initiallyHidden;
  const listeners = new Set<() => void>();

  return {
    get hidden() {
      return hidden;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    setHidden(next: boolean) {
      hidden = next;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function createFakeWindow(width: number, height: number): ResizableWindow & {
  resize(nextWidth: number, nextHeight: number): void;
  listenerCount(): number;
} {
  let innerWidth = width;
  let innerHeight = height;
  const listeners = new Set<() => void>();

  return {
    get innerWidth() {
      return innerWidth;
    },
    get innerHeight() {
      return innerHeight;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    resize(nextWidth: number, nextHeight: number) {
      innerWidth = nextWidth;
      innerHeight = nextHeight;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

describe("SCENE_KEYS", () => {
  it("defines Boot, Lobby, Game and Results scenes", () => {
    expect(Object.values(SCENE_KEYS)).toEqual(["Boot", "Lobby", "Game", "Results"]);
  });
});

describe("attachVisibilityPause", () => {
  it("pauses when tab becomes hidden and resumes when visible again", () => {
    const game = createFakeGame();
    const doc = createFakeDocument(false);
    const onPauseChange = vi.fn();

    const detach = attachVisibilityPause(game, doc, onPauseChange);

    expect(game.isPaused).toBe(false);
    expect(doc.listenerCount()).toBe(1);

    doc.setHidden(true);
    expect(game.isPaused).toBe(true);
    expect(game.pauseCalls).toBe(1);
    expect(onPauseChange).toHaveBeenLastCalledWith(true);

    doc.setHidden(true);
    expect(game.pauseCalls).toBe(1);

    doc.setHidden(false);
    expect(game.isPaused).toBe(false);
    expect(game.resumeCalls).toBe(1);
    expect(onPauseChange).toHaveBeenLastCalledWith(false);

    detach();
    expect(doc.listenerCount()).toBe(0);

    doc.setHidden(true);
    expect(game.isPaused).toBe(false);
  });

  it("pauses immediately if mounted while tab is already hidden", () => {
    const game = createFakeGame();
    const doc = createFakeDocument(true);
    const onPauseChange = vi.fn();

    const detach = attachVisibilityPause(game, doc, onPauseChange);

    expect(game.isPaused).toBe(true);
    expect(game.pauseCalls).toBe(1);
    expect(onPauseChange).toHaveBeenCalledWith(true);

    detach();
  });
});

describe("attachContainerResize", () => {
  it("reports container dimension changes and deduplicates repeated sizes", () => {
    const container = { clientWidth: 1280, clientHeight: 720 };
    const win = createFakeWindow(1280, 720);
    const onResize = vi.fn();

    const detach = attachContainerResize(container, win, onResize);

    container.clientWidth = 800;
    container.clientHeight = 600;
    win.resize(800, 600);
    expect(onResize).toHaveBeenCalledTimes(1);
    expect(onResize).toHaveBeenLastCalledWith(800, 600);

    // Same dimensions again should not trigger another resize
    win.resize(800, 600);
    expect(onResize).toHaveBeenCalledTimes(1);

    // Zero dimensions are ignored
    container.clientWidth = 0;
    container.clientHeight = 0;
    win.resize(0, 0);
    expect(onResize).toHaveBeenCalledTimes(1);

    // Fallback to window size if container reports 0
    win.resize(640, 480);
    expect(onResize).toHaveBeenCalledTimes(2);
    expect(onResize).toHaveBeenLastCalledWith(640, 480);

    detach();
    expect(win.listenerCount()).toBe(0);
  });
});
