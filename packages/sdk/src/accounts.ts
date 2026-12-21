import { Buffer } from "buffer";
import type { IdlAccounts, IdlTypes } from "@coral-xyz/anchor";
import { PublicKey, type Commitment, type Connection } from "@solana/web3.js";
import { SNATCHERS_PROGRAM_ID } from "./constants.js";
import { getSnatchersCoder, type Snatchers } from "./idl/index.js";
import {
  findBasePda,
  findBotAuthorityPda,
  findConfigPda,
  findPlayerPda,
  resolveRoomAddress,
  type U64Input,
} from "./pda.js";

export type ConfigAccount = IdlAccounts<Snatchers>["config"];
export type RoomAccount = IdlAccounts<Snatchers>["room"];
export type PlayerStateAccount = IdlAccounts<Snatchers>["playerState"];
export type BaseAccount = IdlAccounts<Snatchers>["base"];
export type BotAuthorityAccount = IdlAccounts<Snatchers>["botAuthority"];

export type CreatureRec = IdlTypes<Snatchers>["creatureRec"];
export type BeltItem = IdlTypes<Snatchers>["beltItem"];
export type PendingRoll = IdlTypes<Snatchers>["pendingRoll"];
export type Carried = IdlTypes<Snatchers>["carried"];
export type CarryKind = IdlTypes<Snatchers>["carryKind"];
export type MoveSample = IdlTypes<Snatchers>["moveSample"];
export type RoomState = IdlTypes<Snatchers>["roomState"];
export type SessionTokenV2 = IdlTypes<Snatchers>["sessionTokenV2"];

export type RoomStateName = "lobby" | "running" | "ended" | "settled" | "settling";
export type CarryKindName = "bought" | "stolen";

export type SnatchersAccountName = "config" | "room" | "playerState" | "base" | "botAuthority";

export interface FetchAccountOptions {
  commitment?: Commitment;
  programId?: PublicKey;
}

function toBuffer(data: Uint8Array | Buffer): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Decodes raw account bytes using Anchor's `BorshAccountsCoder` for the Snatchers IDL. */
export function decodeAccount<K extends SnatchersAccountName>(
  accountName: K,
  data: Uint8Array | Buffer,
): IdlAccounts<Snatchers>[K] {
  return getSnatchersCoder().accounts.decode<IdlAccounts<Snatchers>[K]>(
    accountName,
    toBuffer(data),
  );
}

/** Encodes a typed Snatchers account struct (including its 8-byte discriminator). */
export async function encodeAccount<K extends SnatchersAccountName>(
  accountName: K,
  account: IdlAccounts<Snatchers>[K],
): Promise<Buffer> {
  return getSnatchersCoder().accounts.encode(accountName, account);
}

export function decodeConfig(data: Uint8Array | Buffer): ConfigAccount {
  return decodeAccount("config", data);
}

export function decodeRoom(data: Uint8Array | Buffer): RoomAccount {
  return decodeAccount("room", data);
}

export function decodePlayerState(data: Uint8Array | Buffer): PlayerStateAccount {
  return decodeAccount("playerState", data);
}

export function decodeBase(data: Uint8Array | Buffer): BaseAccount {
  return decodeAccount("base", data);
}

export function decodeBotAuthority(data: Uint8Array | Buffer): BotAuthorityAccount {
  return decodeAccount("botAuthority", data);
}

export function encodeConfig(account: ConfigAccount): Promise<Buffer> {
  return encodeAccount("config", account);
}

export function encodeRoom(account: RoomAccount): Promise<Buffer> {
  return encodeAccount("room", account);
}

export function encodePlayerState(account: PlayerStateAccount): Promise<Buffer> {
  return encodeAccount("playerState", account);
}

export function encodeBase(account: BaseAccount): Promise<Buffer> {
  return encodeAccount("base", account);
}

/** Extracts the variant name from an Anchor-decoded `RoomState` enum object. */
export function getRoomStateName(state: RoomState): RoomStateName {
  if ("lobby" in state) return "lobby";
  if ("running" in state) return "running";
  if ("ended" in state) return "ended";
  if ("settled" in state) return "settled";
  if ("settling" in state) return "settling";
  throw new Error(`Unknown RoomState variant: ${JSON.stringify(state)}`);
}

/** Extracts the variant name from an Anchor-decoded `CarryKind` enum object. */
export function getCarryKindName(kind: CarryKind): CarryKindName {
  if ("bought" in kind) return "bought";
  if ("stolen" in kind) return "stolen";
  throw new Error(`Unknown CarryKind variant: ${JSON.stringify(kind)}`);
}

/** Returns true when a seat pubkey in `Room.players` is occupied (non-default). */
export function isSeatOccupied(authority: PublicKey): boolean {
  return !authority.equals(PublicKey.default);
}

export interface OccupiedSeat {
  seatIndex: number;
  authority: PublicKey;
  playerAddress: PublicKey;
  baseAddress: PublicKey;
}

/** Returns all occupied seats in ascending seat index order with derived PDAs. */
export function getOccupiedSeats(
  roomAddress: PublicKey,
  room: RoomAccount,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): OccupiedSeat[] {
  const seats: OccupiedSeat[] = [];
  for (let seatIndex = 0; seatIndex < room.players.length; seatIndex++) {
    const authority = room.players[seatIndex];
    if (!authority || !isSeatOccupied(authority)) {
      continue;
    }
    seats.push({
      seatIndex,
      authority,
      playerAddress: findPlayerPda(roomAddress, authority, programId)[0],
      baseAddress: findBasePda(roomAddress, seatIndex, programId)[0],
    });
  }
  return seats;
}

/** Occupied seat accounts in the order `crank_tick` and `end_round` expect: player, then base. */
export function getSeatAccounts(
  roomAddress: PublicKey,
  room: RoomAccount,
  programId: PublicKey = SNATCHERS_PROGRAM_ID,
): PublicKey[] {
  return getOccupiedSeats(roomAddress, room, programId).flatMap((seat) => [
    seat.playerAddress,
    seat.baseAddress,
  ]);
}

export async function fetchConfig(
  connection: Connection,
  options: FetchAccountOptions = {},
): Promise<ConfigAccount | null> {
  const [address] = findConfigPda(options.programId ?? SNATCHERS_PROGRAM_ID);
  const info = await connection.getAccountInfo(address, options.commitment);
  return info ? decodeConfig(info.data) : null;
}

/** Returns the whitelist entry of a bot wallet, or null if it may not call `assign_bot`. */
export async function fetchBotAuthority(
  connection: Connection,
  authority: PublicKey,
  options: FetchAccountOptions = {},
): Promise<BotAuthorityAccount | null> {
  const [address] = findBotAuthorityPda(authority, options.programId ?? SNATCHERS_PROGRAM_ID);
  const info = await connection.getAccountInfo(address, options.commitment);
  return info ? decodeBotAuthority(info.data) : null;
}

export async function fetchRoom(
  connection: Connection,
  roomIdOrAddress: U64Input | PublicKey,
  options: FetchAccountOptions = {},
): Promise<RoomAccount | null> {
  const address = resolveRoomAddress(roomIdOrAddress, options.programId ?? SNATCHERS_PROGRAM_ID);
  const info = await connection.getAccountInfo(address, options.commitment);
  return info ? decodeRoom(info.data) : null;
}

export async function fetchPlayerState(
  connection: Connection,
  playerAddress: PublicKey,
  options: Omit<FetchAccountOptions, "programId"> = {},
): Promise<PlayerStateAccount | null> {
  const info = await connection.getAccountInfo(playerAddress, options.commitment);
  return info ? decodePlayerState(info.data) : null;
}

export async function fetchPlayerStateByAuthority(
  connection: Connection,
  roomIdOrAddress: U64Input | PublicKey,
  authority: PublicKey,
  options: FetchAccountOptions = {},
): Promise<PlayerStateAccount | null> {
  const programId = options.programId ?? SNATCHERS_PROGRAM_ID;
  const roomAddress = resolveRoomAddress(roomIdOrAddress, programId);
  const [playerAddress] = findPlayerPda(roomAddress, authority, programId);
  return fetchPlayerState(connection, playerAddress, { commitment: options.commitment });
}

export async function fetchBase(
  connection: Connection,
  baseAddress: PublicKey,
  options: Omit<FetchAccountOptions, "programId"> = {},
): Promise<BaseAccount | null> {
  const info = await connection.getAccountInfo(baseAddress, options.commitment);
  return info ? decodeBase(info.data) : null;
}

export async function fetchBaseByIndex(
  connection: Connection,
  roomIdOrAddress: U64Input | PublicKey,
  baseIdx: number,
  options: FetchAccountOptions = {},
): Promise<BaseAccount | null> {
  const programId = options.programId ?? SNATCHERS_PROGRAM_ID;
  const roomAddress = resolveRoomAddress(roomIdOrAddress, programId);
  const [baseAddress] = findBasePda(roomAddress, baseIdx, programId);
  return fetchBase(connection, baseAddress, { commitment: options.commitment });
}
