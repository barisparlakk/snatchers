import type { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import {
  BASE_SEED,
  BOT_AUTHORITY_SEED,
  BPF_LOADER_UPGRADEABLE_ID,
  BUFFER_SEED,
  COLLECTION_AUTHORITY_SEED,
  COLLECTION_SEED,
  CONFIG_SEED,
  CREATURE_ASSET_SEED,
  DELEGATION_METADATA_SEED,
  DELEGATION_PROGRAM_ID,
  DELEGATION_RECORD_SEED,
  HYDRA_CRANK_SEED,
  HYDRA_EPHEMERAL_PROGRAM_ID,
  PLAYER_SEED,
  ROOM_SEED,
  SNATCHERS_PROGRAM_ID,
  UNDELEGATE_BUFFER_SEED,
  VRF_IDENTITY_SEED,
} from "./constants.js";

export type U64Input = bigint | number | BN;

const MAX_U64 = 0xffff_ffff_ffff_ffffn;

/**
 * Converts a non-negative integer (`bigint`, safe `number`, or Anchor `BN`)
 * into a validated unsigned 64-bit `bigint`.
 */
export function toU64BigInt(value: U64Input): bigint {
  let result: bigint;
  if (typeof value === "bigint") {
    result = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Expected non-negative safe integer for u64, got ${String(value)}`);
    }
    result = BigInt(value);
  } else {
    result = BigInt(value.toString(10));
  }

  if (result < 0n || result > MAX_U64) {
    throw new RangeError(`u64 out of range: ${result.toString()}`);
  }
  return result;
}

/**
 * Encodes a u64 value as an 8-byte little-endian `Uint8Array`.
 */
export function u64ToLeBytes(value: U64Input): Uint8Array {
  const n = toU64BigInt(value);
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0, n, true);
  return bytes;
}

function assertU8(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(`Expected u8 integer for ${label}, got ${String(value)}`);
  }
  return value;
}

/** Derives the global Config PDA (`["config"]`). */
export function findConfigPda(programId: PublicKey = SNATCHERS_PROGRAM_ID): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([CONFIG_SEED], programId);
}

/** Derives a Room PDA (`["room", room_id_le_bytes]`). */
export function findRoomPda(
  roomId: U64Input,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([ROOM_SEED, u64ToLeBytes(roomId)], programId);
}

/** Derives a PlayerState PDA (`["player", room, authority]`). */
export function findPlayerPda(
  room: PublicKey,
  authority: PublicKey,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [PLAYER_SEED, room.toBytes(), authority.toBytes()],
    programId,
  );
}

/** Derives a Base PDA (`["base", room, base_idx]`). */
export function findBasePda(
  room: PublicKey,
  baseIdx: number,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  assertU8(baseIdx, "baseIdx");
  return PublicKey.findProgramAddressSync(
    [BASE_SEED, room.toBytes(), Uint8Array.of(baseIdx)],
    programId,
  );
}

/** Derives the whitelist PDA of a bot wallet (`["bot_authority", authority]`). */
export function findBotAuthorityPda(
  authority: PublicKey,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([BOT_AUTHORITY_SEED, authority.toBytes()], programId);
}

/** Derives the Metaplex Core collection that every cashed-out creature belongs to. */
export function findCollectionPda(
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([COLLECTION_SEED], programId);
}

/** Derives the PDA that signs mints and updates for the collection. */
export function findCollectionAuthorityPda(
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([COLLECTION_AUTHORITY_SEED], programId);
}

/** Derives the NFT address of a creature. The account exists once the creature is cashed out. */
export function findCreatureAssetPda(
  creatureId: U64Input,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [CREATURE_ASSET_SEED, u64ToLeBytes(creatureId)],
    programId,
  );
}

/** Derives the program identity PDA that signs VRF requests (`["identity"]`). */
export function findVrfIdentityPda(
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([VRF_IDENTITY_SEED], programId);
}

/** Derives the room's Hydra crank PDA. The room sponsors it with an all-zero seed. */
export function findHydraCrankPda(
  room: PublicKey,
  hydraProgramId: PublicKey = HYDRA_EPHEMERAL_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [HYDRA_CRANK_SEED, room.toBytes(), new Uint8Array(32)],
    hydraProgramId,
  );
}

/** Derives the upgradeable loader ProgramData PDA for the snatchers program. */
export function findProgramDataPda(
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([programId.toBytes()], BPF_LOADER_UPGRADEABLE_ID);
}

/** Derives the MagicBlock delegation buffer PDA (`["buffer", target]`, owned by `ownerProgramId`). */
export function findBufferPda(
  target: PublicKey,
  ownerProgramId: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([BUFFER_SEED, target.toBytes()], ownerProgramId);
}

/** Derives the MagicBlock delegation record PDA (`["delegation", target]`). */
export function findDelegationRecordPda(
  target: PublicKey,
  delegationProgramId: PublicKey = DELEGATION_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [DELEGATION_RECORD_SEED, target.toBytes()],
    delegationProgramId,
  );
}

/** Derives the MagicBlock delegation metadata PDA (`["delegation-metadata", target]`). */
export function findDelegationMetadataPda(
  target: PublicKey,
  delegationProgramId: PublicKey = DELEGATION_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [DELEGATION_METADATA_SEED, target.toBytes()],
    delegationProgramId,
  );
}

export interface DelegationPdas {
  buffer: PublicKey;
  delegationRecord: PublicKey;
  delegationMetadata: PublicKey;
}

/** Derives the trio of MagicBlock delegation PDAs for a target account. */
export function findDelegationPdas(
  target: PublicKey,
  ownerProgramId: PublicKey = SNATCHERS_PROGRAM_ID,
  delegationProgramId: PublicKey = DELEGATION_PROGRAM_ID,
): DelegationPdas {
  return {
    buffer: findBufferPda(target, ownerProgramId)[0],
    delegationRecord: findDelegationRecordPda(target, delegationProgramId)[0],
    delegationMetadata: findDelegationMetadataPda(target, delegationProgramId)[0],
  };
}

/** Derives the MagicBlock undelegation buffer PDA (`["undelegate-buffer", baseAccount]`). */
export function findUndelegateBufferPda(
  baseAccount: PublicKey,
  delegationProgramId: PublicKey = DELEGATION_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [UNDELEGATE_BUFFER_SEED, baseAccount.toBytes()],
    delegationProgramId,
  );
}

/** Resolves either a numeric room ID or an explicit room `PublicKey` to a `PublicKey`. */
export function resolveRoomAddress(
  roomIdOrAddress: U64Input | PublicKey,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): PublicKey {
  if (roomIdOrAddress instanceof PublicKey) {
    return roomIdOrAddress;
  }
  return findRoomPda(roomIdOrAddress, programId)[0];
}
