"use client";

import { useEffect, useId, useRef, type CSSProperties } from "react";
import { isTypingTarget } from "../input/keymap";
import styles from "./SettingsPanel.module.css";
import { settingsStore, useSettings, type SettingsStore } from "./store";
import type { BotDifficulty, ReducedMotionPreference } from "./types";

const FOCUSABLE_SELECTOR = "button:not([disabled]), input:not([disabled]), a[href]";

interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
}

const REDUCED_MOTION_OPTIONS: readonly Option<ReducedMotionPreference>[] = [
  { value: "system", label: "System" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

const BOT_DIFFICULTY_OPTIONS: readonly Option<BotDifficulty>[] = [
  { value: "easy", label: "Easy" },
  { value: "normal", label: "Normal" },
  { value: "hard", label: "Hard" },
];

const VOLUMES = [
  { key: "master", label: "Overall volume" },
  { key: "music", label: "Music" },
  { key: "sfx", label: "Sound effects" },
] as const;

/** A focused slider is an input, but nobody types letters into it. */
function acceptsText(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement && target.type === "range") return false;
  return isTypingTarget(target);
}

/** Toggles mute with `M` anywhere on the page, except while typing or with a modifier held. */
export function useMuteShortcut(
  enabled = true,
  store: SettingsStore = settingsStore,
  onToggle?: (muted: boolean) => void,
): void {
  const onToggleRef = useRef(onToggle);
  useEffect(() => {
    onToggleRef.current = onToggle;
  }, [onToggle]);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.toLowerCase() !== "m" || acceptsText(event.target)) return;
      onToggleRef.current?.(store.toggleMute().muted);
    };

    // Capture: the open settings dialog keeps its key presses away from the game
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [enabled, store]);
}

interface SegmentedProps<T extends string> {
  readonly label: string;
  readonly note: string;
  readonly options: readonly Option<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}

function Segmented<T extends string>({ label, note, options, value, onChange }: SegmentedProps<T>) {
  const id = useId();
  return (
    <section className={styles.section}>
      <h3 id={`${id}-label`} className={styles.sectionTitle}>
        {label}
      </h3>
      <div
        className={styles.segmentedGroup}
        role="group"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-note`}
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            className={styles.segmentedButton}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p id={`${id}-note`} className={styles.fieldNote}>
        {note}
      </p>
    </section>
  );
}

export interface SettingsPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly store?: SettingsStore;
  /** Called on every button press, for example to emit `uiClick`. */
  readonly onUiClick?: () => void;
  /** Binds `M` for as long as this component is mounted, open or not. Defaults to true. */
  readonly enableMuteShortcut?: boolean;
}

export function SettingsPanel({
  open,
  onClose,
  store = settingsStore,
  onUiClick,
  enableMuteShortcut = true,
}: SettingsPanelProps) {
  const settings = useSettings(store);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const pressedBackdropRef = useRef(false);
  const id = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useMuteShortcut(enableMuteShortcut, store, () => onUiClick?.());

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const returnFocusTo = document.activeElement;
    dialog.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const outside = !dialog.contains(active) || active === dialog;

      if (event.shiftKey && (active === first || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
        returnFocusTo.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  const close = () => {
    onUiClick?.();
    onClose();
  };

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        pressedBackdropRef.current = event.target === event.currentTarget;
        // Keeps focus in the dialog, so closing can hand it back to the opener
        if (pressedBackdropRef.current) event.preventDefault();
      }}
      // Press and release must both land here: a slider drag that ends outside keeps it open
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedBackdropRef.current) onClose();
      }}
      // The game listens on window: without this, Space would tag instead of pressing a button
      onKeyDown={(event) => event.stopPropagation()}
      data-testid="settings-backdrop"
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        data-testid="settings-dialog"
      >
        <header className={styles.header}>
          <h2 id={`${id}-title`} className={styles.title}>
            Settings
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            onClick={close}
            aria-label="Close settings"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M4 4L14 14M14 4L4 14" stroke="currentColor" strokeWidth="2.2" />
            </svg>
          </button>
        </header>

        <div className={styles.body}>
          <section className={styles.section} aria-labelledby={`${id}-sound`}>
            <div className={styles.soundHeader}>
              <h3 id={`${id}-sound`} className={styles.sectionTitle}>
                {settings.muted ? "Sound is off" : "Sound"}
              </h3>
              <button
                type="button"
                className={
                  settings.muted ? `${styles.muteButton} ${styles.muted}` : styles.muteButton
                }
                aria-keyshortcuts="M"
                onClick={() => {
                  store.toggleMute();
                  onUiClick?.();
                }}
                data-testid="settings-mute-toggle"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M2 5.5H5L9 2.5V13.5L5 10.5H2V5.5Z" fill="currentColor" />
                  <path
                    d={
                      settings.muted
                        ? "M11 6L15 10M15 6L11 10"
                        : "M11.5 5.2C12.7 6.3 12.7 9.7 11.5 10.8M13.5 3.6C15.4 5.5 15.4 10.5 13.5 12.4"
                    }
                    stroke="currentColor"
                    strokeWidth="1.7"
                  />
                </svg>
                {settings.muted ? "Unmute" : "Mute"}
                <kbd className={styles.keyCap} aria-hidden="true">
                  M
                </kbd>
              </button>
            </div>

            {VOLUMES.map(({ key, label }) => {
              const percent = Math.round(settings[key] * 100);
              return (
                <div key={key} className={styles.sliderRow}>
                  <label htmlFor={`${id}-${key}`} className={styles.sliderLabel}>
                    {label}
                  </label>
                  <output htmlFor={`${id}-${key}`} className={styles.sliderValue}>
                    {percent}%
                  </output>
                  <input
                    id={`${id}-${key}`}
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={percent}
                    aria-valuetext={`${percent}%`}
                    className={styles.sliderInput}
                    style={{ "--fill": `${percent}%` } as CSSProperties}
                    onChange={(event) => store.update({ [key]: Number(event.target.value) / 100 })}
                  />
                </div>
              );
            })}
          </section>

          <Segmented
            label="Bot difficulty"
            note="Applies to the next room you join."
            options={BOT_DIFFICULTY_OPTIONS}
            value={settings.botDifficulty}
            onChange={(botDifficulty) => {
              store.update({ botDifficulty });
              onUiClick?.();
            }}
          />

          <Segmented
            label="Reduced motion"
            note="On turns off screen shake, pulsing and confetti. Alerts stay, without moving."
            options={REDUCED_MOTION_OPTIONS}
            value={settings.reducedMotion}
            onChange={(reducedMotion) => {
              store.update({ reducedMotion });
              onUiClick?.();
            }}
          />
        </div>

        <footer className={styles.footer}>
          <button
            type="button"
            className={styles.resetButton}
            onClick={() => {
              store.reset();
              onUiClick?.();
            }}
          >
            Reset to defaults
          </button>
          <button type="button" className={styles.doneButton} onClick={close}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
