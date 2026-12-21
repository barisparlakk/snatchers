export const TUTORIAL_STORAGE_KEY = "snatchers.tutorial";

/** Raise this to show a reworked tutorial to people who saw the old one. */
export const TUTORIAL_STORAGE_VERSION = 1;

export type TutorialDismissStatus = "seen" | "skipped";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Remembers the dismissal for this page load when localStorage is blocked or full,
 * so the tutorial does not come back on every round.
 */
let dismissedThisPageLoad: TutorialDismissStatus | null = null;

function resolveStorage(explicit?: StorageLike): StorageLike | null {
  if (explicit) return explicit;
  if (typeof window === "undefined") return null;
  try {
    // Reading the property itself throws when site data is blocked.
    return window.localStorage;
  } catch {
    return null;
  }
}

function parseStatus(raw: string | null | undefined): TutorialDismissStatus | null {
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as { version?: unknown; status?: unknown } | null;
    if (record?.version !== TUTORIAL_STORAGE_VERSION) return null;
    return record.status === "seen" || record.status === "skipped" ? record.status : null;
  } catch {
    return null;
  }
}

/** How this browser last dismissed the tutorial, or `null` if it has not. */
export function readTutorialDismissal(storage?: StorageLike): TutorialDismissStatus | null {
  try {
    const persisted = parseStatus(resolveStorage(storage)?.getItem(TUTORIAL_STORAGE_KEY));
    if (persisted) return persisted;
  } catch {
    // Blocked storage: use the page-load memory below.
  }
  return dismissedThisPageLoad;
}

export function shouldShowTutorial(storage?: StorageLike): boolean {
  return readTutorialDismissal(storage) === null;
}

export function markTutorialDismissed(status: TutorialDismissStatus, storage?: StorageLike): void {
  dismissedThisPageLoad = status;
  try {
    resolveStorage(storage)?.setItem(
      TUTORIAL_STORAGE_KEY,
      JSON.stringify({ version: TUTORIAL_STORAGE_VERSION, status }),
    );
  } catch {
    // Blocked or full: the page-load memory already has it.
  }
}

/** Forgets the dismissal, so the tutorial shows again the next time the overlay mounts. */
export function replayTutorial(storage?: StorageLike): void {
  dismissedThisPageLoad = null;
  try {
    resolveStorage(storage)?.removeItem(TUTORIAL_STORAGE_KEY);
  } catch {
    // Nothing could have been saved.
  }
}
