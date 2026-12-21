import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
  parseStoredSettings,
  resolveEffectiveReducedMotion,
  sanitizeSettings,
  serializeSettings,
  type SettingsStorageLike,
} from "./store";

function createMemoryStorage(initial: Record<string, string> = {}): SettingsStorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("settings validation and migration", () => {
  it("exposes expected defaults (music 0.35, sfx 0.7, difficulty normal)", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      master: 1,
      music: 0.35,
      sfx: 0.7,
      muted: false,
      reducedMotion: "system",
      botDifficulty: "normal",
    });
  });

  it("clamps numbers to 0..1 and falls back on invalid enums, NaN, and wrong types", () => {
    const cleaned = sanitizeSettings({
      master: 2.4,
      music: -0.5,
      sfx: Number.NaN,
      muted: "yes",
      reducedMotion: "sometimes",
      botDifficulty: "impossible",
    });

    expect(cleaned).toEqual({
      master: 1,
      music: 0,
      sfx: DEFAULT_SETTINGS.sfx,
      muted: false,
      reducedMotion: "system",
      botDifficulty: "normal",
    });
  });

  it("migrates legacy v0 unversioned payloads and recovers from corrupted JSON", () => {
    const legacyRaw = JSON.stringify({
      masterVolume: 0.8,
      musicVolume: 0.25,
      sfxVolume: 0.9,
      muted: true,
      reducedMotion: true,
      botDifficulty: "hard",
    });

    const migrated = parseStoredSettings(legacyRaw);
    expect(migrated.migrated).toBe(true);
    expect(migrated.settings).toEqual({
      master: 0.8,
      music: 0.25,
      sfx: 0.9,
      muted: true,
      reducedMotion: "on",
      botDifficulty: "hard",
    });

    const corrupt = parseStoredSettings("{not-json");
    expect(corrupt.migrated).toBe(true);
    expect(corrupt.settings).toEqual(DEFAULT_SETTINGS);

    const v1Raw = serializeSettings({
      ...DEFAULT_SETTINGS,
      music: 0.5,
      botDifficulty: "easy",
    });
    const parsedV1 = parseStoredSettings(v1Raw);
    expect(parsedV1.migrated).toBe(false);
    expect(parsedV1.settings.music).toBe(0.5);
    expect(parsedV1.settings.botDifficulty).toBe("easy");
  });

  it("hydrates, re-writes migrated storage, syncs cross-tab storage events, and survives blocked storage", () => {
    const storage = createMemoryStorage({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({
        master: 0.6,
        botDifficulty: "easy",
      }),
    });

    const store = new SettingsStore({ storage, listenWindowStorage: false });
    const initial = store.hydrate();
    expect(initial.master).toBe(0.6);
    expect(initial.botDifficulty).toBe("easy");
    // Re-persisted in versioned envelope
    const persisted = JSON.parse(storage.data.get(SETTINGS_STORAGE_KEY) ?? "{}") as {
      version?: number;
      settings?: { master?: number };
    };
    expect(persisted.version).toBe(SETTINGS_SCHEMA_VERSION);
    expect(persisted.settings?.master).toBe(0.6);

    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    store.update({ sfx: 0.45 });
    expect(store.getSnapshot().sfx).toBe(0.45);
    expect(listener).toHaveBeenCalledTimes(1);

    // Cross-tab sync
    const otherTabPayload = serializeSettings({
      ...DEFAULT_SETTINGS,
      muted: true,
      botDifficulty: "hard",
    });
    store.handleStorageEvent(SETTINGS_STORAGE_KEY, otherTabPayload);
    expect(store.getSnapshot().muted).toBe(true);
    expect(store.getSnapshot().botDifficulty).toBe("hard");
    expect(listener).toHaveBeenCalledTimes(2);

    // Unrelated storage key is ignored
    store.handleStorageEvent("other.key", null);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
    store.dispose();

    // Throwing storage falls back gracefully
    const brokenStorage: SettingsStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const safeStore = new SettingsStore({
      storage: brokenStorage,
      listenWindowStorage: false,
    });
    expect(safeStore.hydrate()).toEqual(DEFAULT_SETTINGS);
    expect(() => safeStore.toggleMute()).not.toThrow();
    expect(safeStore.getSnapshot().muted).toBe(true);
  });

  it("resolves effective reduced motion from user preference and system media query", () => {
    expect(resolveEffectiveReducedMotion("system", false)).toBe(false);
    expect(resolveEffectiveReducedMotion("system", true)).toBe(true);
    expect(resolveEffectiveReducedMotion("on", false)).toBe(true);
    expect(resolveEffectiveReducedMotion("off", true)).toBe(false);
  });
});
