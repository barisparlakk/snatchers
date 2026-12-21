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
import type { PlayerStateAccount } from "./accounts.js";
import { MPL_CORE_PROGRAM_ID } from "./market/constants.js";
import { getCamelCaseIdl, getSnatchersCoder } from "./idl/index.js";
import {
  findBasePda,
  findBotAuthorityPda,
  findCollectionAuthorityPda,
  findCollectionPda,
  findCreatureAssetPda,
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

/** The IDL fields the gameplay builders read for each account. */
interface IdlInstructionAccount {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
}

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

/** The seat that acts, and the room it plays in. Shared by every gameplay instruction. */
export interface SeatActionParams {
  /** Transaction signer: the player authority or its session key. */
  payer: PublicKey;
  room: U64Input | PublicKey;
  /** `Room.players` of the current round, from any snapshot. The roster is fixed once it starts. */
  players: readonly PublicKey[];
  /** The acting player's own seat. */
  baseIdx: number;
  /** Session token PDA when `payer` is a session key. */
  sessionToken?: PublicKey | null;
  programId?: PublicKey;
}

type GameplayInstruction =
  | "buy"
  | "place"
  | "sellToBank"
  | "buyInsurance"
  | "lockDoor"
  | "grab"
  | "deposit"
  | "tag"
  | "drop";

/** Player and base addresses of an occupied seat. */
function seatAddresses(room: PublicKey, params: SeatActionParams, baseIdx: number) {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const authority = params.players[baseIdx];
  if (!authority || authority.equals(PublicKey.default)) {
    throw new RangeError(`Seat ${baseIdx} is empty`);
  }
  return {
    player: findPlayerPda(room, authority, programId)[0],
    base: findBasePda(room, baseIdx, programId)[0],
  };
}

/**
 * Assembles a gameplay instruction. Account order and flags come from the IDL. With
 * `settlesIncome`, the seats that aren't named accounts follow as writable player/base pairs,
 * because the program settles every seat's income before a pedestal changes.
 */
function buildSeatActionIx(
  name: GameplayInstruction,
  params: SeatActionParams,
  options: {
    args?: Record<string, unknown>;
    rivalIdx?: number | null;
    rivalNames?: readonly [player: string, base: string];
    settlesIncome?: boolean;
  } = {},
): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const own = seatAddresses(room, params, params.baseIdx);
  const rivalIdx = options.rivalIdx ?? null;
  const rival = rivalIdx === null ? null : seatAddresses(room, params, rivalIdx);
  const [rivalPlayer, rivalBase] = options.rivalNames ?? ["rivalPlayer", "rivalBase"];
  const accounts: Record<string, PublicKey | null> = {
    payer: params.payer,
    room,
    ...own,
    sessionToken: params.sessionToken ?? null,
    [rivalPlayer]: rival?.player ?? null,
    [rivalBase]: rival?.base ?? null,
    magicProgram: MAGIC_PROGRAM_ID,
    magicContext: MAGIC_CONTEXT_ID,
  };

  const definition = getCamelCaseIdl().instructions.find((ix) => ix.name === name)!;
  const keys = (definition.accounts as readonly IdlInstructionAccount[]).map((account) => {
    const pubkey = accounts[account.name];
    if (pubkey === undefined || (pubkey === null && !account.optional)) {
      throw new Error(`${name} needs the account ${account.name}`);
    }
    // Anchor marks a missing optional account with the program ID.
    return {
      pubkey: pubkey ?? programId,
      isSigner: account.signer ?? false,
      isWritable: pubkey !== null && (account.writable ?? false),
    };
  });
  if (options.settlesIncome) {
    params.players.forEach((authority, seat) => {
      if (authority.equals(PublicKey.default) || seat === params.baseIdx || seat === rivalIdx) {
        return;
      }
      const { player, base } = seatAddresses(room, params, seat);
      keys.push(
        { pubkey: player, isSigner: false, isWritable: true },
        { pubkey: base, isSigner: false, isWritable: true },
      );
    });
  }
  return new TransactionInstruction({
    programId,
    keys,
    data: encodeInstructionData(name, options.args ?? {}),
  });
}

export interface BuyParams extends SeatActionParams {
  /** Index into `Room.conveyor`. */
  beltSlot: number;
  /** `creature.id` the player saw there. The program rejects the buy if the slot changed. */
  expectedCreatureId: U64Input;
}

/** Buys a creature off the belt and carries it. The player must be within 40 px of it. */
export function buildBuyIx(params: BuyParams): TransactionInstruction {
  return buildSeatActionIx("buy", params, {
    args: { beltSlot: params.beltSlot, expectedCreatureId: toBN(params.expectedCreatureId) },
  });
}

export interface OwnPedestalParams extends SeatActionParams {
  pedestalIdx: number;
}

/** Puts the bought creature on a free pedestal. The player must be inside their own base. */
export function buildPlaceIx(params: OwnPedestalParams): TransactionInstruction {
  return buildSeatActionIx("place", params, {
    args: { pedestalIdx: params.pedestalIdx },
    settlesIncome: true,
  });
}

/** Sells a placed creature for its bank value, from inside the player's own base. */
export function buildSellToBankIx(params: OwnPedestalParams): TransactionInstruction {
  return buildSeatActionIx("sellToBank", params, {
    args: { pedestalIdx: params.pedestalIdx },
    settlesIncome: true,
  });
}

/** Insures one occupied pedestal, from inside the player's own base. */
export function buildBuyInsuranceIx(params: OwnPedestalParams): TransactionInstruction {
  return buildSeatActionIx("buyInsurance", params, { args: { pedestalIdx: params.pedestalIdx } });
}

/** Locks the player's own door from anywhere. */
export function buildLockDoorIx(params: SeatActionParams): TransactionInstruction {
  return buildSeatActionIx("lockDoor", params);
}

export interface GrabParams extends SeatActionParams {
  /** Seat of the base being raided. */
  rivalIdx: number;
  pedestalIdx: number;
}

/** Grabs a creature from a rival's pedestal. The player must be inside that base, near it. */
export function buildGrabIx(params: GrabParams): TransactionInstruction {
  return buildSeatActionIx("grab", params, {
    args: { baseIdx: params.rivalIdx, pedestalIdx: params.pedestalIdx },
    rivalIdx: params.rivalIdx,
    settlesIncome: true,
  });
}

export interface TagParams extends SeatActionParams {
  /** Seat of the thief who carries one of the player's creatures. */
  carrierIdx: number;
}

/** Tags a nearby thief: the creature returns to its pedestal and the thief is stunned. */
export function buildTagIx(params: TagParams): TransactionInstruction {
  return buildSeatActionIx("tag", params, {
    args: { carrierBaseIdx: params.carrierIdx },
    rivalIdx: params.carrierIdx,
    settlesIncome: true,
  });
}

export interface CarryActionParams extends SeatActionParams {
  /** Seat the carried creature was stolen from: `stolenFromSeat(playerState)`. Null if bought. */
  victimIdx: number | null;
}

/** Seat a carried creature was stolen from, or null when it was bought or nothing is carried. */
export function stolenFromSeat(player: Pick<PlayerStateAccount, "carrying">): number | null {
  const carrying = player.carrying;
  return carrying && "stolen" in carrying.kind ? carrying.fromBase : null;
}

/**
 * Stores the carried creature after the player crossed their own door inward. A stolen creature
 * changes owner here, and the program commits both bases to L1 in the same transaction.
 */
export function buildDepositIx(params: CarryActionParams): TransactionInstruction {
  return buildSeatActionIx("deposit", params, {
    rivalIdx: params.victimIdx,
    rivalNames: ["victimPlayer", "victimBase"],
    settlesIncome: true,
  });
}

/**
 * Drops the carried creature: a stolen one returns to its owner, a bought one to the belt. Fails
 * with `BeltFull` when a bought creature has no belt slot to go to.
 */
export function buildDropIx(params: CarryActionParams): TransactionInstruction {
  return buildSeatActionIx("drop", params, {
    rivalIdx: params.victimIdx,
    rivalNames: ["victimPlayer", "victimBase"],
    settlesIncome: params.victimIdx !== null,
  });
}

export interface SetCollectionParams {
  /** `Config.admin`. */
  admin: PublicKey;
  /** `https://.../collection.json`. Creature metadata lives in `creatures/<id>.json` next to it. */
  uri: string;
  programId?: PublicKey;
}

/** Creates the creature collection on L1, or changes where its metadata is hosted. */
export function buildSetCollectionIx(params: SetCollectionParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const readonly = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: true },
      writable(findConfigPda(programId)[0]),
      writable(findCollectionPda(programId)[0]),
      readonly(findCollectionAuthorityPda(programId)[0]),
      readonly(MPL_CORE_PROGRAM_ID),
      readonly(SystemProgram.programId),
    ],
    data: encodeInstructionData("setCollection", { uri: params.uri }),
  });
}

export interface CashOutParams {
  /** The player's own wallet. A session key can't cash out. */
  owner: PublicKey;
  /** Pays about 0.005 SOL per NFT. Defaults to `owner`. */
  payer?: PublicKey;
  /** Wallet that receives the NFT. Defaults to `owner`. */
  recipient?: PublicKey;
  room: U64Input | PublicKey;
  baseIdx: number;
  pedestalIdx: number;
  /** `id` of the creature on that pedestal. */
  creatureId: U64Input;
  programId?: PublicKey;
}

/**
 * Mints a creature as a Metaplex Core NFT and takes it off its pedestal. Send it to L1 after
 * `settleRound`. The NFT address is `findCreatureAssetPda(creatureId)`.
 */
export function buildCashOutIx(params: CashOutParams): TransactionInstruction {
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  const room = resolveRoomAddress(params.room, programId);
  const readonly = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.payer ?? params.owner, isSigner: true, isWritable: true },
      { pubkey: params.owner, isSigner: true, isWritable: false },
      readonly(params.recipient ?? params.owner),
      readonly(room),
      writable(findBasePda(room, params.baseIdx, programId)[0]),
      readonly(findConfigPda(programId)[0]),
      writable(findCollectionPda(programId)[0]),
      readonly(findCollectionAuthorityPda(programId)[0]),
      writable(findCreatureAssetPda(params.creatureId, programId)[0]),
      readonly(MPL_CORE_PROGRAM_ID),
      readonly(SystemProgram.programId),
    ],
    data: encodeInstructionData("cashOut", { pedestalIdx: params.pedestalIdx }),
  });
}
