export type DoorLockState = "ready" | "active" | "recharging";

export type HudToastKind = "stolen" | "steal" | "info";

export interface HudPedestalSlot {
  readonly occupied: boolean;
  readonly insured: boolean;
  readonly speciesName?: string;
}

export interface HudLockStatus {
  readonly state: DoorLockState;
  readonly remainingMs: number;
  /** Optional total duration for the current active/recharging phase, used for progress fill. */
  readonly totalMs?: number;
}

export interface HudScoreboardRow {
  readonly baseIndex: number;
  readonly name: string;
  readonly netWorthMilli: number;
  readonly isLocal: boolean;
}

export interface HudToast {
  readonly id: string;
  readonly kind: HudToastKind;
  readonly text: string;
}

export interface HudViewModel {
  readonly cashMilli: number;
  readonly incomeMilliPerSec: number;
  readonly netWorthMilli: number;
  readonly roundEndsAtMs: number | null;
  readonly nowMs: number;
  readonly localBaseIndex: number;
  readonly pedestals: readonly HudPedestalSlot[];
  readonly lock: HudLockStatus;
  readonly scoreboard: readonly HudScoreboardRow[];
  readonly toasts: readonly HudToast[];
}
