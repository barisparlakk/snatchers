import { Buffer } from "buffer";
import type { BN as BNType } from "@coral-xyz/anchor";
import {
  PublicKey,
  SYSVAR_SLOT_HASHES_PUBKEY,
  SystemProgram,
  TransactionInstruction,
  type AccountMeta,
} from "@solana/web3.js";
import { BN } from "./anchor.js";
import {
  DEFAULT_DEVNET_ER_VALIDATOR,
  DELEGATION_PROGRAM_ID,
  HYDRA_EPHEMERAL_PROGRAM_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  MAGIC_VAULT_ID,
  SNATCHERS_PROGRAM_ID,
  VRF_EPHEMERAL_QUEUE_ID,
  VRF_PROGRAM_ID,
} from "./constants.js";
import { getSnatchersCoder } from "./idl/index.js";
import {
  findBasePda,
  findBotAuthorityPda,
  findConfigPda,
  findDelegationPdas,
  findHydraCrankPda,
  findPlayerPda,
  findProgramDataPda,
  findRoomPda,
  findUndelegateBufferPda,
  findVrfIdentityPda,
  resolveRoomAddress,
  toU64BigInt,
  type U64Input,
} from "./pda.js";

function encodeInstructionData(name: string, args: Record<string, unknown>): Buffer {
  return getSnatchersCoder().instruction.encode(name, args);
}

function toBN(value: U64Input): BNType {
  return new BN(toU64BigInt(value).toString(10));
}

function toBuffer(bytes: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The five accounts that let `start_round` and `crank_tick` request the next VRF roll. */
export function vrfRequestAccounts(programId: PublicKey = SNATCHERS_PROGRAM_ID): AccountMeta[] {
  return [
    { pubkey: VRF_EPHEMERAL_QUEUE_ID, isSigner: false, isWritable: true },
    { pubkey: findVrfIdentityPda(programId)[0], isSigner: false, isWritable: false },
    { pubkey: VRF_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ];
}

/** The four accounts that let the bell cancel the room's Hydra crank and refund its rent. */
export function hydraCrankAccounts(room: PublicKey): AccountMeta[] {
  return [
    { pubkey: findHydraCrankPda(room)[0], isSigner: false, isWritable: true },
    { pubkey: MAGIC_VAULT_ID, isSigner: false, isWritable: true },
    { pubkey: MAGIC_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: HYDRA_EPHEMERAL_PROGRAM_ID, isSigner: false, isWritable: false },
  ];
}

function writable(pubkeys: readonly PublicKey[]): AccountMeta[] {
  return pubkeys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }));
}

export interface InitConfigParams {
  admin: PublicKey;
  treasury: PublicKey;
  coreCollection: PublicKey;
  config?: PublicKey;
  programData?: PublicKey;
  programId?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildInitConfigIx(params: InitConfigParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const config = params.config ?? findConfigPda(programId)[0];
  const programData = params.programData ?? findProgramDataPda(programId)[0];
  const systemProgram = params.systemProgram ?? SystemProgram.programId;

  const keys: AccountMeta[] = [
    { pubkey: params.admin, isSigner: true, isWritable: true },
    { pubkey: programData, isSigner: false, isWritable: false },
    { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("initConfig", {
    treasury: params.treasury,
    coreCollection: params.coreCollection,
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface CreateRoomParams {
  creator: PublicKey;
  /** Room ID (must match `config.nextRoomId`) used to derive the Room PDA unless `room` is supplied. */
  roomId?: U64Input;
  room?: PublicKey;
  config?: PublicKey;
  maxPlayers: number;
  fillWithBots: boolean;
  msPerSlot: number;
  programId?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildCreateRoomIx(params: CreateRoomParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const config = params.config ?? findConfigPda(programId)[0];
  const room =
    params.room ??
    (params.roomId !== undefined ? findRoomPda(params.roomId, programId)[0] : undefined);
  if (!room) {
    throw new Error("buildCreateRoomIx requires either `room` or `roomId`");
  }
  const systemProgram = params.systemProgram ?? SystemProgram.programId;

  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: true, isWritable: true },
    { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: true },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("createRoom", {
    maxPlayers: params.maxPlayers,
    fillWithBots: params.fillWithBots,
    msPerSlot: params.msPerSlot,
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface JoinRoomParams {
  authority: PublicKey;
  room: U64Input | PublicKey;
  baseIdx: number;
  player?: PublicKey;
  base?: PublicKey;
  programId?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildJoinRoomIx(params: JoinRoomParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const player = params.player ?? findPlayerPda(room, params.authority, programId)[0];
  const base = params.base ?? findBasePda(room, params.baseIdx, programId)[0];
  const systemProgram = params.systemProgram ?? SystemProgram.programId;

  const keys: AccountMeta[] = [
    { pubkey: params.authority, isSigner: true, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: true },
    { pubkey: player, isSigner: false, isWritable: true },
    { pubkey: base, isSigner: false, isWritable: true },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("joinRoom", {
    baseIdx: params.baseIdx,
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface BotAuthorityParams {
  /** `Config.admin`. */
  admin: PublicKey;
  /** Bot wallet to add to or remove from the whitelist. */
  authority: PublicKey;
  programId?: PublicKey;
}

/** Whitelists a bot wallet so it can call `assign_bot` (L1, admin only). */
export function buildAddBotAuthorityIx(params: BotAuthorityParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const keys: AccountMeta[] = [
    { pubkey: params.admin, isSigner: true, isWritable: true },
    { pubkey: findConfigPda(programId)[0], isSigner: false, isWritable: false },
    {
      pubkey: findBotAuthorityPda(params.authority, programId)[0],
      isSigner: false,
      isWritable: true,
    },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ];
  const data = encodeInstructionData("addBotAuthority", { authority: params.authority });
  return new TransactionInstruction({ programId, keys, data });
}

/** Removes a bot wallet from the whitelist and refunds its rent to the admin (L1). */
export function buildRemoveBotAuthorityIx(params: BotAuthorityParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const keys: AccountMeta[] = [
    { pubkey: params.admin, isSigner: true, isWritable: true },
    { pubkey: findConfigPda(programId)[0], isSigner: false, isWritable: false },
    {
      pubkey: findBotAuthorityPda(params.authority, programId)[0],
      isSigner: false,
      isWritable: true,
    },
  ];
  const data = encodeInstructionData("removeBotAuthority", {});
  return new TransactionInstruction({ programId, keys, data });
}

export interface AssignBotParams {
  /** Whitelisted bot wallet. It signs, pays the seat rent and becomes the seat's authority. */
  authority: PublicKey;
  room: U64Input | PublicKey;
  baseIdx: number;
  programId?: PublicKey;
}

/** Seats a whitelisted bot in a lobby created with `fillWithBots` (L1). */
export function buildAssignBotIx(params: AssignBotParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const keys: AccountMeta[] = [
    { pubkey: params.authority, isSigner: true, isWritable: true },
    {
      pubkey: findBotAuthorityPda(params.authority, programId)[0],
      isSigner: false,
      isWritable: false,
    },
    ...writable([
      room,
      findPlayerPda(room, params.authority, programId)[0],
      findBasePda(room, params.baseIdx, programId)[0],
    ]),
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ];
  const data = encodeInstructionData("assignBot", { baseIdx: params.baseIdx });
  return new TransactionInstruction({ programId, keys, data });
}

export interface DelegatePlayerParams {
  creator: PublicKey;
  room: U64Input | PublicKey;
  baseIdx: number;
  /** Player PDA. If omitted, derived from `room` and `playerAuthority`. */
  player?: PublicKey;
  playerAuthority?: PublicKey;
  validator?: PublicKey;
  programId?: PublicKey;
  delegationProgram?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildDelegatePlayerIx(params: DelegatePlayerParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const delegationProgram = params.delegationProgram ?? DELEGATION_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;
  const validator = params.validator ?? DEFAULT_DEVNET_ER_VALIDATOR;
  const room = resolveRoomAddress(params.room, programId);
  const player =
    params.player ??
    (params.playerAuthority
      ? findPlayerPda(room, params.playerAuthority, programId)[0]
      : undefined);
  if (!player) {
    throw new Error("buildDelegatePlayerIx requires either `player` or `playerAuthority`");
  }

  const { buffer, delegationRecord, delegationMetadata } = findDelegationPdas(
    player,
    programId,
    delegationProgram,
  );

  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: true, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: true },
    { pubkey: buffer, isSigner: false, isWritable: true },
    { pubkey: delegationRecord, isSigner: false, isWritable: true },
    { pubkey: delegationMetadata, isSigner: false, isWritable: true },
    { pubkey: player, isSigner: false, isWritable: true },
    { pubkey: validator, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    { pubkey: delegationProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("delegatePlayer", {
    baseIdx: params.baseIdx,
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface DelegateBaseParams {
  creator: PublicKey;
  room: U64Input | PublicKey;
  baseIdx: number;
  base?: PublicKey;
  validator?: PublicKey;
  programId?: PublicKey;
  delegationProgram?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildDelegateBaseIx(params: DelegateBaseParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const delegationProgram = params.delegationProgram ?? DELEGATION_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;
  const validator = params.validator ?? DEFAULT_DEVNET_ER_VALIDATOR;
  const room = resolveRoomAddress(params.room, programId);
  const base = params.base ?? findBasePda(room, params.baseIdx, programId)[0];

  const { buffer, delegationRecord, delegationMetadata } = findDelegationPdas(
    base,
    programId,
    delegationProgram,
  );

  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: true, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: true },
    { pubkey: buffer, isSigner: false, isWritable: true },
    { pubkey: delegationRecord, isSigner: false, isWritable: true },
    { pubkey: delegationMetadata, isSigner: false, isWritable: true },
    { pubkey: base, isSigner: false, isWritable: true },
    { pubkey: validator, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    { pubkey: delegationProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("delegateBase", {
    baseIdx: params.baseIdx,
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface DelegateRoomParams {
  creator: PublicKey;
  room: U64Input | PublicKey;
  validator?: PublicKey;
  programId?: PublicKey;
  delegationProgram?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildDelegateRoomIx(params: DelegateRoomParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const delegationProgram = params.delegationProgram ?? DELEGATION_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;
  const validator = params.validator ?? DEFAULT_DEVNET_ER_VALIDATOR;
  const room = resolveRoomAddress(params.room, programId);

  const { buffer, delegationRecord, delegationMetadata } = findDelegationPdas(
    room,
    programId,
    delegationProgram,
  );

  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: true, isWritable: true },
    { pubkey: buffer, isSigner: false, isWritable: true },
    { pubkey: delegationRecord, isSigner: false, isWritable: true },
    { pubkey: delegationMetadata, isSigner: false, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: true },
    { pubkey: validator, isSigner: false, isWritable: false },
    { pubkey: programId, isSigner: false, isWritable: false },
    { pubkey: delegationProgram, isSigner: false, isWritable: false },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("delegateRoom", {});

  return new TransactionInstruction({ programId, keys, data });
}

export interface StartRoundParams {
  creator: PublicKey;
  room: U64Input | PublicKey;
  /**
   * Request the first VRF roll in the same transaction. Defaults to true. Set it to false only
   * on a local ER that has no VRF oracle; the belt then stays empty.
   */
  requestVrf?: boolean;
  programId?: PublicKey;
}

export function buildStartRoundIx(params: StartRoundParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);

  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: true, isWritable: false },
    { pubkey: room, isSigner: false, isWritable: true },
    ...((params.requestVrf ?? true) ? vrfRequestAccounts(programId) : []),
  ];

  const data = encodeInstructionData("startRound", {});
  return new TransactionInstruction({ programId, keys, data });
}

export interface ScheduleCrankParams {
  creator: PublicKey;
  room: U64Input | PublicKey;
  programId?: PublicKey;
}

/**
 * Schedules `crank_tick` on Hydra once per second until the bell (ER, creator only). Send it
 * once, right after `start_round`.
 */
export function buildScheduleCrankIx(params: ScheduleCrankParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: true, isWritable: false },
    { pubkey: room, isSigner: false, isWritable: true },
    ...hydraCrankAccounts(room),
  ];
  const data = encodeInstructionData("scheduleCrank", {});
  return new TransactionInstruction({ programId, keys, data });
}

export interface CrankTickParams {
  room: U64Input | PublicKey;
  /** Every occupied seat in ascending order, player before base (`getSeatAccounts`). */
  seatAccounts: readonly PublicKey[];
  /** Pass `Room.crankScheduled`: the tick that rings the bell must cancel a scheduled crank. */
  crankScheduled: boolean;
  /** Request the next VRF roll when one is due. Defaults to true. */
  requestVrf?: boolean;
  programId?: PublicKey;
}

/**
 * Permissionless tick (ER): settles income, moves the belt, spawns and rings the bell. Hydra
 * normally sends it. A keeper can send the same instruction if the crank stops.
 */
export function buildCrankTickIx(params: CrankTickParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const keys: AccountMeta[] = [
    ...writable([room, ...params.seatAccounts]),
    ...(params.crankScheduled ? hydraCrankAccounts(room) : []),
    ...((params.requestVrf ?? true) ? vrfRequestAccounts(programId) : []),
  ];
  const data = encodeInstructionData("crankTick", {});
  return new TransactionInstruction({ programId, keys, data });
}

export interface MovePlayerParams {
  /** Transaction signer (player authority or authorized session signer). */
  payer: PublicKey;
  room: U64Input | PublicKey;
  /** PlayerState PDA. If omitted, derived from `room` and `playerAuthority ?? payer`. */
  player?: PublicKey;
  /** Player authority wallet, used to derive `player` PDA when signing via a session key. */
  playerAuthority?: PublicKey;
  x: number;
  y: number;
  clientSequence: U64Input;
  /** Optional MagicBlock session token PDA (pass `null`/`undefined` when signing directly). */
  sessionToken?: PublicKey | null;
  /** Required by the program when stepping across an occupied rival base threshold. */
  rivalBase?: PublicKey | null;
  programId?: PublicKey;
}

export function buildMovePlayerIx(params: MovePlayerParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const player =
    params.player ?? findPlayerPda(room, params.playerAuthority ?? params.payer, programId)[0];

  const keys: AccountMeta[] = [
    { pubkey: params.payer, isSigner: true, isWritable: false },
    { pubkey: room, isSigner: false, isWritable: false },
    { pubkey: player, isSigner: false, isWritable: true },
    { pubkey: params.sessionToken ?? programId, isSigner: false, isWritable: false },
    { pubkey: params.rivalBase ?? programId, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("movePlayer", {
    x: params.x,
    y: params.y,
    clientSequence: toBN(params.clientSequence),
  });

  return new TransactionInstruction({ programId, keys, data });
}

export interface EndRoundParams {
  payer: PublicKey;
  room: U64Input | PublicKey;
  /** Every occupied seat in ascending order, player before base (`getSeatAccounts`). */
  seatAccounts: readonly PublicKey[];
  /** Pass `Room.crankScheduled`: ending the round must cancel a crank that is still scheduled. */
  crankScheduled: boolean;
  programId?: PublicKey;
}

export function buildEndRoundIx(params: EndRoundParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);

  const keys: AccountMeta[] = [
    { pubkey: params.payer, isSigner: true, isWritable: false },
    ...writable([room, ...params.seatAccounts]),
    ...(params.crankScheduled ? hydraCrankAccounts(room) : []),
  ];

  const data = encodeInstructionData("endRound", {});
  return new TransactionInstruction({ programId, keys, data });
}

export interface ReleaseRoomAccountsParams {
  payer: PublicKey;
  room: U64Input | PublicKey;
  playerMask: number;
  baseMask: number;
  /** Writable target accounts in ascending seat order (player before base), or `[room]` when masks are 0. */
  targets: readonly PublicKey[];
  magicProgram?: PublicKey;
  magicContext?: PublicKey;
  programId?: PublicKey;
}

function buildReleaseIx(
  instructionName: "settleRound" | "abortRoom",
  params: ReleaseRoomAccountsParams,
): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const magicProgram = params.magicProgram ?? MAGIC_PROGRAM_ID;
  const magicContext = params.magicContext ?? MAGIC_CONTEXT_ID;

  const keys: AccountMeta[] = [
    { pubkey: params.payer, isSigner: true, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: false },
    { pubkey: magicProgram, isSigner: false, isWritable: false },
    { pubkey: magicContext, isSigner: false, isWritable: true },
    ...params.targets.map((pubkey) => ({
      pubkey,
      isSigner: false,
      isWritable: true,
    })),
  ];

  const data = encodeInstructionData(instructionName, {
    playerMask: params.playerMask,
    baseMask: params.baseMask,
  });

  return new TransactionInstruction({ programId, keys, data });
}

export function buildSettleRoundIx(params: ReleaseRoomAccountsParams): TransactionInstruction {
  return buildReleaseIx("settleRound", params);
}

export function buildAbortRoomIx(params: ReleaseRoomAccountsParams): TransactionInstruction {
  return buildReleaseIx("abortRoom", params);
}

export interface FinalizeRoomParams {
  creator: PublicKey;
  room: U64Input | PublicKey;
  /** All delegated seat accounts in ascending seat order, player before base (read-only). */
  seatAccounts: readonly PublicKey[];
  programId?: PublicKey;
}

export function buildFinalizeRoomIx(params: FinalizeRoomParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);

  const keys: AccountMeta[] = [
    { pubkey: params.creator, isSigner: false, isWritable: true },
    { pubkey: room, isSigner: false, isWritable: true },
    ...params.seatAccounts.map((pubkey) => ({
      pubkey,
      isSigner: false,
      isWritable: false,
    })),
  ];

  const data = encodeInstructionData("finalizeRoom", {});
  return new TransactionInstruction({ programId, keys, data });
}

export interface ProcessUndelegationParams {
  baseAccount: PublicKey;
  payer: PublicKey;
  accountSeeds: readonly (Uint8Array | Buffer)[];
  buffer?: PublicKey;
  delegationProgram?: PublicKey;
  programId?: PublicKey;
  systemProgram?: PublicKey;
}

export function buildProcessUndelegationIx(
  params: ProcessUndelegationParams,
): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const delegationProgram = params.delegationProgram ?? DELEGATION_PROGRAM_ID;
  const systemProgram = params.systemProgram ?? SystemProgram.programId;
  const buffer = params.buffer ?? findUndelegateBufferPda(params.baseAccount, delegationProgram)[0];

  const keys: AccountMeta[] = [
    { pubkey: params.baseAccount, isSigner: false, isWritable: true },
    { pubkey: buffer, isSigner: false, isWritable: false },
    { pubkey: params.payer, isSigner: false, isWritable: true },
    { pubkey: systemProgram, isSigner: false, isWritable: false },
  ];

  const data = encodeInstructionData("processUndelegation", {
    accountSeeds: params.accountSeeds.map(toBuffer),
  });

  return new TransactionInstruction({ programId, keys, data });
}
