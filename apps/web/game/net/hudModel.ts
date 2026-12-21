import { isSeatOccupied, type RoomSnapshot, type SlotClock } from "sdk";
import { CASH_SCALE, DOOR_LOCK_DURATION_MS, DOOR_LOCK_RECHARGE_MS } from "shared";
import type { HudLockStatus, HudScoreboardRow, HudToast, HudViewModel } from "../hud/types";
import { getBaseColorTheme } from "../render/palette";
import { bankValue, speciesName } from "./roundEvents";

/** Everybody is known by their base color. The HUD adds "(You)" to the local player. */
export function seatName(seat: number): string {
  return `${getBaseColorTheme(seat).name} crew`;
}

/** Cash plus the bank value of everything owned, including what the player carries home. */
export function netWorthMilli(snapshot: RoomSnapshot, seat: number): number {
  const player = snapshot.players.get(seat)?.state;
  if (!player) return 0;
  const pedestals = snapshot.bases.get(seat)?.state.pedestals ?? [];
  const owned = pedestals.reduce((sum, item) => sum + (item ? bankValue(item) : 0), 0);
  const carried = player.carrying ? bankValue(player.carrying.creature) : 0;
  return Number(player.cash.toString()) + (owned + carried) * CASH_SCALE;
}

export function scoreboard(snapshot: RoomSnapshot, localSeat: number | null): HudScoreboardRow[] {
  const seats = snapshot.room?.players.flatMap((key, seat) => (isSeatOccupied(key) ? [seat] : []));
  return (seats ?? [])
    .map((seat) => ({
      baseIndex: seat,
      name: seatName(seat),
      netWorthMilli: netWorthMilli(snapshot, seat),
      isLocal: seat === localSeat,
    }))
    .sort((a, b) => b.netWorthMilli - a.netWorthMilli || a.baseIndex - b.baseIndex);
}

export function lockStatus(
  snapshot: RoomSnapshot,
  seat: number,
  clock: SlotClock,
  nowMs: number,
): HudLockStatus {
  const base = snapshot.bases.get(seat)?.state;
  const active = base ? clock.msUntil(base.lockUntilSlot.toNumber(), nowMs) : 0;
  if (active > 0) return { state: "active", remainingMs: active, totalMs: DOOR_LOCK_DURATION_MS };
  const recharge = base ? clock.msUntil(base.lockReadySlot.toNumber(), nowMs) : 0;
  if (recharge > 0) {
    return { state: "recharging", remainingMs: recharge, totalMs: DOOR_LOCK_RECHARGE_MS };
  }
  return { state: "ready", remainingMs: 0 };
}

export function hudModel(
  snapshot: RoomSnapshot,
  localSeat: number,
  clock: SlotClock,
  toasts: readonly HudToast[],
  nowMs: number,
): HudViewModel {
  const base = snapshot.bases.get(localSeat)?.state;
  const pedestals = base?.pedestals ?? [];
  return {
    cashMilli: Number(snapshot.players.get(localSeat)?.state.cash.toString() ?? 0),
    incomeMilliPerSec: pedestals.reduce((sum, item) => sum + (item?.incomeMilli ?? 0), 0),
    netWorthMilli: netWorthMilli(snapshot, localSeat),
    roundEndsAtMs: snapshot.room
      ? nowMs + clock.msUntil(snapshot.room.endSlot.toNumber(), nowMs)
      : null,
    nowMs,
    localBaseIndex: localSeat,
    pedestals: pedestals.map((item, index) => ({
      occupied: item !== null,
      insured: clock.msUntil(base!.insuredUntilSlot[index]!.toNumber(), nowMs) > 0,
      speciesName: item ? speciesName(item) : undefined,
    })),
    lock: lockStatus(snapshot, localSeat, clock, nowMs),
    scoreboard: scoreboard(snapshot, localSeat),
    toasts,
  };
}
