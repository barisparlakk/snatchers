"use client";

import { useSyncExternalStore } from "react";
import type {
  BotDifficulty,
  GameSettings,
  GameSettingsPatch,
  ReducedMotionPreference,
  StoredSettingsEnvelope,
} from "./types";

export const SETTINGS_STORAGE_KEY = "snatchers.settings";
export const SETTINGS_SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS: GameSettings = Object.freeze({
  master: 1,
  music: 0.35,
  sfx: 0.7,
  muted: false,
  reducedMotion: "system",
  botDifficulty: "normal",
});

const VALID_REDUCED_MOTION: ReadonlySet<string> = new Set(["system", "on", "off"]);
const VALID_BOT_DIFFICULTY: ReadonlySet<string> = new Set(["easy", "normal", "hard"]);

export interface SettingsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return Math.round(value * 1000) / 1000;
}

function parseReducedMotion(
  value: unknown,
  fallback: ReducedMotionPreference,
): ReducedMotionPreference {
  if (typeof value === "boolean") {
    // Support legacy boolean values from pre-v1 drafts
    return value ? "on" : "off";
  }
  if (typeof value === "string" && VALID_REDUCED_MOTION.has(value)) {
    return value as ReducedMotionPreference;
  }
  return fallback;
}

function parseBotDifficulty(value: unknown, fallback: BotDifficulty): BotDifficulty {
  if (typeof value === "string" && VALID_BOT_DIFFICULTY.has(value)) {
    return value as BotDifficulty;
  }
  return fallback;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates and clamps an arbitrary object into a complete, safe GameSettings record.
 */
export function sanitizeSettings(
  input: unknown,
  base: GameSettings = DEFAULT_SETTINGS,
): GameSettings {
  if (!isPlainRecord(input)) {
    return base;
  }

  return Object.freeze({
    master: clampUnit(input.master, base.master),
    music: clampUnit(input.music, base.music),
    sfx: clampUnit(input.sfx, base.sfx),
    muted: typeof input.muted === "boolean" ? input.muted : base.muted,
    reducedMotion: parseReducedMotion(input.reducedMotion, base.reducedMotion),
    botDifficulty: parseBotDifficulty(input.botDifficulty, base.botDifficulty),
  });
}

/**
 * Parses and migrates serialized settings from storage.
 * Supports:
 * - Current v1 envelope: `{ version: 1, settings: { ... } }`
 * - Legacy unversioned v0 object: `{ master, music, sfx, ... }` (including `volume` or boolean `reducedMotion`)
 * - Unknown future versions: extracts recognized fields safely and falls back to defaults.
 */
export function parseStoredSettings(raw: string | null | undefined): {
  readonly settings: GameSettings;
  readonly migrated: boolean;
} {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { settings: DEFAULT_SETTINGS, migrated: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { settings: DEFAULT_SETTINGS, migrated: true };
  }

  if (!isPlainRecord(parsed)) {
    return { settings: DEFAULT_SETTINGS, migrated: true };
  }

  if (parsed.version === SETTINGS_SCHEMA_VERSION && isPlainRecord(parsed.settings)) {
    return {
      settings: sanitizeSettings(parsed.settings, DEFAULT_SETTINGS),
      migrated: false,
    };
  }

  // Legacy v0 or foreign-version envelope
  const candidate = isPlainRecord(parsed.settings) ? parsed.settings : parsed;
  const legacyCandidate: Record<string, unknown> = { ...candidate };

  // Legacy field aliases from early prototypes
  if (legacyCandidate.master === undefined && typeof legacyCandidate.masterVolume === "number") {
    legacyCandidate.master = legacyCandidate.masterVolume;
  }
  if (legacyCandidate.music === undefined && typeof legacyCandidate.musicVolume === "number") {
    legacyCandidate.music = legacyCandidate.musicVolume;
  }
  if (legacyCandidate.sfx === undefined && typeof legacyCandidate.sfxVolume === "number") {
    legacyCandidate.sfx = legacyCandidate.sfxVolume;
  }

  return {
    settings: sanitizeSettings(legacyCandidate, DEFAULT_SETTINGS),
    migrated: true,
  };
}

export function serializeSettings(settings: GameSettings): string {
  const envelope: StoredSettingsEnvelope = {
    version: SETTINGS_SCHEMA_VERSION,
    settings,
  };
  return JSON.stringify(envelope);
}

export function areSettingsEqual(a: GameSettings, b: GameSettings): boolean {
  return (
    a.master === b.master &&
    a.music === b.music &&
    a.sfx === b.sfx &&
    a.muted === b.muted &&
    a.reducedMotion === b.reducedMotion &&
    a.botDifficulty === b.botDifficulty
  );
}

export function resolveEffectiveReducedMotion(
  preference: ReducedMotionPreference,
  systemPrefersReducedMotion: boolean,
): boolean {
  if (preference === "on") return true;
  if (preference === "off") return false;
  return systemPrefersReducedMotion;
}

function getDefaultStorage(): SettingsStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export type SettingsListener = () => void;

export interface SettingsStoreOptions {
  readonly storageKey?: string;
  readonly storage?: SettingsStorageLike | null;
  readonly listenWindowStorage?: boolean;
}

/**
 * External store backed by versioned localStorage with cross-tab sync and SSR safety.
 */
export class SettingsStore {
  private readonly storageKey: string;
  private readonly storageOverride: SettingsStorageLike | null | undefined;
  private readonly listenWindowStorage: boolean;
  private readonly listeners = new Set<SettingsListener>();

  private current: GameSettings = DEFAULT_SETTINGS;
  private hydrated = false;
  private storageListenerBound: ((event: StorageEvent) => void) | null = null;

  constructor(options: SettingsStoreOptions = {}) {
    this.storageKey = options.storageKey ?? SETTINGS_STORAGE_KEY;
    this.storageOverride = options.storage;
    this.listenWindowStorage = options.listenWindowStorage ?? true;
  }

  private getStorage(): SettingsStorageLike | null {
    if (this.storageOverride !== undefined) {
      return this.storageOverride;
    }
    return getDefaultStorage();
  }

  public hydrate(): GameSettings {
    if (this.hydrated) {
      return this.current;
    }
    this.hydrated = true;

    const storage = this.getStorage();
    if (!storage) {
      return this.current;
    }

    try {
      const raw = storage.getItem(this.storageKey);
      if (raw !== null) {
        const { settings, migrated } = parseStoredSettings(raw);
        this.current = settings;
        if (migrated) {
          this.persist(settings);
        }
      }
    } catch {
      this.current = DEFAULT_SETTINGS;
    }

    return this.current;
  }

  public getSnapshot = (): GameSettings => {
    if (typeof window !== "undefined" && !this.hydrated) {
      this.hydrate();
    }
    return this.current;
  };

  public getServerSnapshot = (): GameSettings => {
    return DEFAULT_SETTINGS;
  };

  public update(patch: GameSettingsPatch): GameSettings {
    this.hydrate();
    const next = sanitizeSettings({ ...this.current, ...patch }, this.current);
    if (areSettingsEqual(this.current, next)) {
      return this.current;
    }
    this.current = next;
    this.persist(next);
    this.notify();
    return this.current;
  }

  public reset(): GameSettings {
    this.hydrate();
    if (areSettingsEqual(this.current, DEFAULT_SETTINGS)) {
      this.persist(DEFAULT_SETTINGS);
      return this.current;
    }
    this.current = DEFAULT_SETTINGS;
    this.persist(DEFAULT_SETTINGS);
    this.notify();
    return this.current;
  }

  public toggleMute(): GameSettings {
    const snapshot = this.getSnapshot();
    return this.update({ muted: !snapshot.muted });
  }

  public subscribe = (listener: SettingsListener): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.attachStorageListener();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.detachStorageListener();
      }
    };
  };

  public handleStorageEvent(key: string | null, newValue: string | null): void {
    if (key !== null && key !== this.storageKey) {
      return;
    }
    this.hydrated = true;
    const next =
      newValue === null ? DEFAULT_SETTINGS : parseStoredSettings(newValue).settings;
    if (areSettingsEqual(this.current, next)) {
      return;
    }
    this.current = next;
    this.notify();
  }

  public dispose(): void {
    this.listeners.clear();
    this.detachStorageListener();
  }

  private persist(settings: GameSettings): void {
    const storage = this.getStorage();
    if (!storage) return;
    try {
      storage.setItem(this.storageKey, serializeSettings(settings));
    } catch {
      // Ignore storage quota or private-mode security errors
    }
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  private attachStorageListener(): void {
    if (!this.listenWindowStorage || typeof window === "undefined") return;
    if (this.storageListenerBound !== null) return;

    this.storageListenerBound = (event: StorageEvent) => {
      this.handleStorageEvent(event.key, event.newValue);
    };
    window.addEventListener("storage", this.storageListenerBound);
  }

  private detachStorageListener(): void {
    if (typeof window === "undefined" || this.storageListenerBound === null) return;
    window.removeEventListener("storage", this.storageListenerBound);
    this.storageListenerBound = null;
  }
}

export const settingsStore = new SettingsStore();

export function getSettings(): GameSettings {
  return settingsStore.getSnapshot();
}

export function updateSettings(patch: GameSettingsPatch): GameSettings {
  return settingsStore.update(patch);
}

export function resetSettings(): GameSettings {
  return settingsStore.reset();
}

export function toggleMute(): GameSettings {
  return settingsStore.toggleMute();
}

export function subscribeSettings(listener: SettingsListener): () => void {
  return settingsStore.subscribe(listener);
}

/**
 * React hook subscribed to the versioned settings store via `useSyncExternalStore`.
 */
export function useSettings(store: SettingsStore = settingsStore): GameSettings {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}

// System reduced-motion external store for React components
const systemReducedMotionListeners = new Set<() => void>();
let systemMediaQuery: MediaQueryList | null = null;
let systemMediaHandler: (() => void) | null = null;

function subscribeSystemReducedMotion(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  if (systemMediaQuery === null) {
    systemMediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    systemMediaHandler = () => {
      for (const fn of Array.from(systemReducedMotionListeners)) {
        fn();
      }
    };
    systemMediaQuery.addEventListener("change", systemMediaHandler);
  }
  systemReducedMotionListeners.add(listener);
  return () => {
    systemReducedMotionListeners.delete(listener);
    if (
      systemReducedMotionListeners.size === 0 &&
      systemMediaQuery !== null &&
      systemMediaHandler !== null
    ) {
      systemMediaQuery.removeEventListener("change", systemMediaHandler);
      systemMediaQuery = null;
      systemMediaHandler = null;
    }
  };
}

function getSystemReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (systemMediaQuery !== null) {
    return systemMediaQuery.matches;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getSystemReducedMotionServerSnapshot(): boolean {
  return false;
}

/**
 * Returns the effective reduced-motion flag combining user setting and OS preference.
 */
export function useEffectiveReducedMotion(store: SettingsStore = settingsStore): boolean {
  const settings = useSettings(store);
  const systemReduced = useSyncExternalStore(
    subscribeSystemReducedMotion,
    getSystemReducedMotionSnapshot,
    getSystemReducedMotionServerSnapshot,
  );
  return resolveEffectiveReducedMotion(settings.reducedMotion, systemReduced);
}
