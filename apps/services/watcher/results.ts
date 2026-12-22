import {
  getCarryKindName,
  isSeatOccupied,
  type BaseAccount,
  type CreatureRec,
  type PlayerStateAccount,
  type RoomAccount,
} from "sdk";
import {
  BANK_VALUE_RATE_BPS,
  MUTATION_BY_ID,
  PEDESTALS_PER_BASE,
  RARITY_BY_ID,
  SPECIES_BY_ID,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import type { SdkPublicKey } from "./config.js";

/**
 * Database lifecycle status for `public.rooms.status`.
 * Maps onchain `RoomState`:
 * - `Lobby` -> `lobby`
 * - `Running` -> `running`
 * - `Settling` (ER bell rung, awaiting L1 undelegation + `finalize_room`) -> `ended`
 * - `Ended` / `Settled` (L1 `finalize_room` complete, or aborted lobby closed) -> `settled`
 */
export type DbRoomStatus = "lobby" | "running" | "ended" | "settled";

export interface MvpCreatureJson {
  readonly species: number;
  readonly rarity: number;
  readonly mutation: number;
  /** Milli-cash bank value (safe integer when <= MAX_SAFE_INTEGER, else canonical decimal string). */
  readonly bank_value: number | string;
}

export interface RoomWriteInput {
  readonly id: bigint;
  readonly roomPda: string;
  readonly status: DbRoomStatus;
  readonly maxPlayers: number;
  readonly humans: number;
  readonly bots: number;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly winner: string | null;
  readonly startSlot: bigint | null;
  readonly endSlot: bigint | null;
  readonly commitSignatures: readonly string[];
}

export interface PlayerResultWriteInput {
  readonly roomId: bigint;
  readonly playerPubkey: string;
  readonly displayName: string | null;
  readonly baseIdx: number;
  readonly isBot: boolean;
  readonly rank: number;
  readonly netWorthMilli: bigint;
  readonly finalCashMilli: bigint;
  readonly steals: number;
  readonly stolenFrom: number;
  readonly tags: number;
  readonly biggestStealValueMilli: bigint;
  readonly creaturesCashedOut: number;
  readonly cashedOutAssets: readonly string[];
  readonly mvpCreature: MvpCreatureJson | null;
}

export interface PlayerStealStats {
  readonly steals: number;
  readonly stolenFrom: number;
  readonly biggestStealValueMilli: bigint;
}

/**
 * A creature already cashed out on L1 before the watcher could read the pre-cash-out base.
 * When `traits` is non-null (recovered from the Metaplex Core Asset Attributes plugin or
 * cached from earlier ER snapshots), its bank value is included in net worth and MVP ranking.
 * When `traits` is null, net worth is flagged incomplete in logs rather than guessed.
 */
export interface CashedOutCreatureRecord {
  readonly creatureId: bigint;
  readonly owner: string;
  readonly asset: string;
  readonly traits: {
    readonly species: number;
    readonly rarity: number;
    readonly mutation: number;
  } | null;
}

export interface ComputeResultsInput {
  readonly roomId: bigint;
  readonly roomAddress: SdkPublicKey;
  readonly room: RoomAccount;
  readonly players: ReadonlyMap<number, { readonly authority: SdkPublicKey; readonly state: PlayerStateAccount }>;
  readonly bases: ReadonlyMap<number, { readonly state: BaseAccount }>;
  readonly stealStatsByPlayer?: ReadonlyMap<string, PlayerStealStats>;
  readonly tagsByPlayer?: ReadonlyMap<string, number>;
  readonly cashedOutCreatures?: readonly CashedOutCreatureRecord[];
  /** Seat authorities that are bots although `PlayerState.is_bot` is false. */
  readonly pageBots?: ReadonlySet<string>;
}

export interface ComputedRoundOutcome {
  readonly results: readonly PlayerResultWriteInput[];
  readonly winner: string | null;
  readonly humans: number;
  readonly bots: number;
  /** Players whose net worth is missing at least one cashed-out creature whose traits could not be recovered. */
  readonly incompletePlayers: readonly {
    readonly playerPubkey: string;
    readonly creatureId: bigint;
    readonly asset: string;
  }[];
}

interface ResolvedCreature {
  readonly id: bigint;
  readonly species: number;
  readonly rarity: number;
  readonly mutation: number;
  readonly bankValueMilli: bigint;
}

/**
 * Computes a creature's bank value in milli-cash using pure integer BigInt arithmetic.
 *
 * Matches `docs/GAME_DESIGN.md` §6 ("Bank value = 70% × base_price × rarity_price_mult ×
 * mutation_income_mult") and `programs/snatchers/src/constants.rs::calc_creature_bank_value_milli`
 * (`scaled * BANK_VALUE_RATE_BPS / 10_000`).
 */
export function creatureBankValueMilli(
  species: number,
  rarity: number,
  mutation: number,
): bigint {
  const speciesDef = SPECIES_BY_ID[species as SpeciesId];
  const rarityDef = RARITY_BY_ID[rarity as RarityId];
  const mutationDef = MUTATION_BY_ID[mutation as MutationId];
  if (!speciesDef || !rarityDef || !mutationDef) {
    throw new RangeError(
      `Invalid creature traits: species=${String(species)}, rarity=${String(rarity)}, mutation=${String(mutation)}`,
    );
  }
  return (
    (BigInt(speciesDef.basePriceMilli) *
      BigInt(rarityDef.priceMultiplier) *
      BigInt(mutationDef.incomeMultiplier) *
      BigInt(BANK_VALUE_RATE_BPS)) /
    10_000n
  );
}

function bnToBigInt(value: { toString(base?: number): string }): bigint {
  return BigInt(value.toString(10));
}

function toResolvedCreature(rec: CreatureRec): ResolvedCreature {
  return {
    id: bnToBigInt(rec.id),
    species: rec.species,
    rarity: rec.rarity,
    mutation: rec.mutation,
    bankValueMilli: creatureBankValueMilli(rec.species, rec.rarity, rec.mutation),
  };
}

function isBetterMvp(candidate: ResolvedCreature, current: ResolvedCreature): boolean {
  if (candidate.bankValueMilli !== current.bankValueMilli) {
    return candidate.bankValueMilli > current.bankValueMilli;
  }
  if (candidate.rarity !== current.rarity) return candidate.rarity > current.rarity;
  if (candidate.mutation !== current.mutation) return candidate.mutation > current.mutation;
  if (candidate.species !== current.species) return candidate.species > current.species;
  return candidate.id < current.id;
}

function toMvpJson(creature: ResolvedCreature): MvpCreatureJson {
  return {
    species: creature.species,
    rarity: creature.rarity,
    mutation: creature.mutation,
    bank_value:
      creature.bankValueMilli <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(creature.bankValueMilli)
        : creature.bankValueMilli.toString(10),
  };
}

/**
 * Counts hydrated human and bot seats from a snapshot, always within `room.maxPlayers`.
 * `pageBots` holds the authorities of bots that joined like ordinary players.
 */
export function countHumansAndBots(
  room: RoomAccount,
  players: ReadonlyMap<number, { readonly state: PlayerStateAccount }>,
  pageBots: ReadonlySet<string> = new Set(),
): { humans: number; bots: number } {
  let humans = 0;
  let bots = 0;
  for (let seat = 0; seat < room.players.length; seat++) {
    const authority = room.players[seat];
    if (!authority || !isSeatOccupied(authority)) continue;
    const player = players.get(seat);
    if (!player) continue;
    if (player.state.isBot || pageBots.has(authority.toBase58())) {
      bots++;
    } else {
      humans++;
    }
  }
  return { humans, bots };
}

/**
 * Pure computation of round standings, net worth, winner, and per-player MVP creature from
 * final `Room`, `PlayerState`, and `Base` accounts.
 *
 * Economic rules (`docs/GAME_DESIGN.md` §2, §6, §11 and `programs/snatchers/src/instructions/crank_tick.rs`):
 * - Net worth = `final_cash + Σ bank_value(creatures on own pedestals)` in milli-cash (1000 = 1 cash).
 * - If any player is still carrying a creature in the input snapshot (e.g. captured right before
 *   `return_carries` completed at the bell):
 *   1. Stolen carries return to their original owner's reserved pedestal.
 *   2. Bought carries go to the buyer's first free unreserved pedestal; if none is free, their
 *      bank value is added to the buyer's `final_cash`.
 * - Recovered `CreatureCashedOut` creatures whose `creatureId` is no longer on the player's
 *   pedestals are restored into that player's creature set without double-counting.
 * - Deterministic ranking tie-break: `net_worth` desc, `steals` desc, `final_cash` desc,
 *   `player_pubkey` asc.
 */
export function computeRoundResults(input: ComputeResultsInput): ComputedRoundOutcome {
  const { room, players, bases, roomId } = input;
  const stealStatsByPlayer = input.stealStatsByPlayer ?? new Map<string, PlayerStealStats>();
  const tagsByPlayer = input.tagsByPlayer ?? new Map<string, number>();
  const cashedOutCreatures = input.cashedOutCreatures ?? [];

  // Working copy per occupied seat so bell carry returns can be applied purely.
  const seatCash = new Map<number, bigint>();
  const seatPedestals = new Map<number, Array<ResolvedCreature | null>>();
  const seatReservedMask = new Map<number, number>();
  const seatAuthority = new Map<number, string>();
  const seatIsBot = new Map<number, boolean>();

  for (let seat = 0; seat < room.players.length; seat++) {
    const authority = room.players[seat];
    if (!authority || !isSeatOccupied(authority)) continue;

    const playerSnap = players.get(seat);
    const baseSnap = bases.get(seat);

    seatAuthority.set(seat, (playerSnap?.authority ?? authority).toBase58());
    seatIsBot.set(
      seat,
      (playerSnap?.state.isBot ?? false) || (input.pageBots?.has(authority.toBase58()) ?? false),
    );
    seatCash.set(seat, playerSnap ? bnToBigInt(playerSnap.state.cash) : 0n);

    const pedestals: Array<ResolvedCreature | null> = Array.from(
      { length: PEDESTALS_PER_BASE },
      (_, idx) => {
        const rec = baseSnap?.state.pedestals[idx] ?? null;
        return rec ? toResolvedCreature(rec) : null;
      },
    );
    seatPedestals.set(seat, pedestals);
    seatReservedMask.set(seat, baseSnap?.state.reservedPedestals ?? 0);
  }

  // Pass 1: return any still-carried Stolen creatures to their owner's reserved pedestal
  // (mirrors `crank_tick.rs::return_carries` + `raid.rs::restore_stolen`).
  for (const [seat] of seatAuthority) {
    const carry = players.get(seat)?.state.carrying ?? null;
    if (!carry || getCarryKindName(carry.kind) !== "stolen") continue;
    const victimSeat = carry.fromBase;
    const victimPedestals = seatPedestals.get(victimSeat);
    if (!victimPedestals) continue;
    const slotIdx = carry.fromPedestal;
    const resolved = toResolvedCreature(carry.creature);
    const alreadyPresent = victimPedestals.some((c) => c !== null && c.id === resolved.id);
    if (!alreadyPresent && slotIdx >= 0 && slotIdx < victimPedestals.length) {
      if (victimPedestals[slotIdx] === null) {
        victimPedestals[slotIdx] = resolved;
      } else {
        const freeIdx = victimPedestals.findIndex((c) => c === null);
        if (freeIdx !== -1) {
          victimPedestals[freeIdx] = resolved;
        }
      }
      const mask = seatReservedMask.get(victimSeat) ?? 0;
      seatReservedMask.set(victimSeat, mask & ~(1 << slotIdx));
    }
  }

  // Pass 2: return any still-carried Bought creatures to the first free unreserved pedestal,
  // or credit bank value in cash if all pedestals are full (`GAME_DESIGN.md` §11).
  for (const [seat] of seatAuthority) {
    const carry = players.get(seat)?.state.carrying ?? null;
    if (!carry || getCarryKindName(carry.kind) !== "bought") continue;
    const ownPedestals = seatPedestals.get(seat);
    if (!ownPedestals) continue;
    const resolved = toResolvedCreature(carry.creature);
    if (ownPedestals.some((c) => c !== null && c.id === resolved.id)) continue;

    const reservedMask = seatReservedMask.get(seat) ?? 0;
    const freeIdx = ownPedestals.findIndex(
      (ped, idx) => ped === null && (reservedMask & (1 << idx)) === 0,
    );
    if (freeIdx !== -1) {
      ownPedestals[freeIdx] = resolved;
    } else {
      seatCash.set(seat, (seatCash.get(seat) ?? 0n) + resolved.bankValueMilli);
    }
  }

  // Index cashed-out records by owner pubkey, deduplicated by asset address.
  const cashOutsByOwner = new Map<string, CashedOutCreatureRecord[]>();
  const seenAssets = new Set<string>();
  for (const record of cashedOutCreatures) {
    if (seenAssets.has(record.asset)) continue;
    seenAssets.add(record.asset);
    const list = cashOutsByOwner.get(record.owner) ?? [];
    list.push(record);
    cashOutsByOwner.set(record.owner, list);
  }

  const incompletePlayers: Array<{
    readonly playerPubkey: string;
    readonly creatureId: bigint;
    readonly asset: string;
  }> = [];

  type UnrankedRow = Omit<PlayerResultWriteInput, "rank">;
  const unranked: UnrankedRow[] = [];
  let humans = 0;
  let bots = 0;

  for (const [seat, playerPubkey] of seatAuthority) {
    const isBot = seatIsBot.get(seat) ?? false;
    if (isBot) bots++;
    else humans++;

    const finalCashMilli = seatCash.get(seat) ?? 0n;
    const pedestals = seatPedestals.get(seat) ?? [];
    const ownedCreatures: ResolvedCreature[] = pedestals.filter(
      (entry): entry is ResolvedCreature => entry !== null,
    );
    const ownedIds = new Set<bigint>(ownedCreatures.map((c) => c.id));

    const ownerCashOuts = cashOutsByOwner.get(playerPubkey) ?? [];
    const cashedOutAssets: string[] = [];
    for (const cashOut of ownerCashOuts) {
      cashedOutAssets.push(cashOut.asset);
      // Only add back creatures that are missing from the pedestals (L1 post-cash-out recovery).
      if (!ownedIds.has(cashOut.creatureId)) {
        if (cashOut.traits) {
          ownedCreatures.push({
            id: cashOut.creatureId,
            species: cashOut.traits.species,
            rarity: cashOut.traits.rarity,
            mutation: cashOut.traits.mutation,
            bankValueMilli: creatureBankValueMilli(
              cashOut.traits.species,
              cashOut.traits.rarity,
              cashOut.traits.mutation,
            ),
          });
          ownedIds.add(cashOut.creatureId);
        } else {
          incompletePlayers.push({
            playerPubkey,
            creatureId: cashOut.creatureId,
            asset: cashOut.asset,
          });
        }
      }
    }

    let creatureTotalMilli = 0n;
    let mvp: ResolvedCreature | null = null;
    for (const creature of ownedCreatures) {
      creatureTotalMilli += creature.bankValueMilli;
      if (mvp === null || isBetterMvp(creature, mvp)) {
        mvp = creature;
      }
    }

    const netWorthMilli = finalCashMilli + creatureTotalMilli;
    const stealStats = stealStatsByPlayer.get(playerPubkey);
    const tags = tagsByPlayer.get(playerPubkey) ?? 0;

    unranked.push({
      roomId,
      playerPubkey,
      displayName: null,
      baseIdx: seat,
      isBot,
      netWorthMilli,
      finalCashMilli,
      steals: stealStats?.steals ?? 0,
      stolenFrom: stealStats?.stolenFrom ?? 0,
      tags,
      biggestStealValueMilli: stealStats?.biggestStealValueMilli ?? 0n,
      creaturesCashedOut: cashedOutAssets.length,
      cashedOutAssets,
      mvpCreature: mvp ? toMvpJson(mvp) : null,
    });
  }

  // Deterministic ranking: net worth desc, steals desc, final cash desc, pubkey asc.
  unranked.sort((a, b) => {
    if (a.netWorthMilli !== b.netWorthMilli) {
      return a.netWorthMilli > b.netWorthMilli ? -1 : 1;
    }
    if (a.steals !== b.steals) {
      return b.steals - a.steals;
    }
    if (a.finalCashMilli !== b.finalCashMilli) {
      return a.finalCashMilli > b.finalCashMilli ? -1 : 1;
    }
    return a.playerPubkey < b.playerPubkey ? -1 : a.playerPubkey > b.playerPubkey ? 1 : 0;
  });

  const results: PlayerResultWriteInput[] = unranked.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));

  return {
    results,
    winner: results[0]?.playerPubkey ?? null,
    humans,
    bots,
    incompletePlayers,
  };
}

export interface ErL1Discrepancy {
  readonly seatIndex: number;
  readonly playerPubkey: string;
  readonly kind: "cash_mismatch" | "missing_pedestal_without_cashout" | "extra_pedestal_on_l1";
  readonly detail: string;
}

/**
 * Cross-checks the last ER `Settling` snapshot against the finalized L1 `Ended` snapshot.
 * Pedestals emptied on L1 by a known `CreatureCashedOut` event are expected and do not count
 * as discrepancies.
 */
export function compareErAndL1Snapshots(
  er: Pick<ComputeResultsInput, "room" | "players" | "bases">,
  l1: Pick<ComputeResultsInput, "room" | "players" | "bases">,
  cashedOutIds: ReadonlySet<bigint>,
): ErL1Discrepancy[] {
  const discrepancies: ErL1Discrepancy[] = [];

  for (let seat = 0; seat < er.room.players.length; seat++) {
    const authority = er.room.players[seat];
    if (!authority || !isSeatOccupied(authority)) continue;
    const playerPubkey = authority.toBase58();

    const erPlayer = er.players.get(seat)?.state;
    const l1Player = l1.players.get(seat)?.state;
    if (erPlayer && l1Player) {
      const erCash = bnToBigInt(erPlayer.cash);
      const l1Cash = bnToBigInt(l1Player.cash);
      if (erCash !== l1Cash) {
        discrepancies.push({
          seatIndex: seat,
          playerPubkey,
          kind: "cash_mismatch",
          detail: `ER cash ${erCash.toString(10)} != L1 cash ${l1Cash.toString(10)}`,
        });
      }
    }

    const erBase = er.bases.get(seat)?.state;
    const l1Base = l1.bases.get(seat)?.state;
    if (erBase && l1Base) {
      const erIds = new Set<bigint>();
      const l1Ids = new Set<bigint>();
      for (const ped of erBase.pedestals) {
        if (ped) erIds.add(bnToBigInt(ped.id));
      }
      for (const ped of l1Base.pedestals) {
        if (ped) l1Ids.add(bnToBigInt(ped.id));
      }
      for (const id of erIds) {
        if (!l1Ids.has(id) && !cashedOutIds.has(id)) {
          discrepancies.push({
            seatIndex: seat,
            playerPubkey,
            kind: "missing_pedestal_without_cashout",
            detail: `Creature ${id.toString(10)} present on ER pedestal but absent on L1 without CreatureCashedOut`,
          });
        }
      }
      for (const id of l1Ids) {
        if (!erIds.has(id)) {
          discrepancies.push({
            seatIndex: seat,
            playerPubkey,
            kind: "extra_pedestal_on_l1",
            detail: `Creature ${id.toString(10)} present on L1 pedestal but absent on ER snapshot`,
          });
        }
      }
    }
  }

  return discrepancies;
}
