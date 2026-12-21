import {
  Connection,
  PublicKey,
  type AccountInfo,
  type Commitment,
  type Context,
} from "@solana/web3.js";
import {
  decodeBase,
  decodePlayerState,
  decodeRoom,
  getOccupiedSeats,
  type BaseAccount,
  type PlayerStateAccount,
  type RoomAccount,
} from "./accounts.js";
import { DEFAULT_ER_RPC_URL, DEFAULT_ER_WS_URL, SNATCHERS_PROGRAM_ID } from "./constants.js";
import type { ConnectionManager } from "./connections.js";
import { resolveRoomAddress, toU64BigInt, type U64Input } from "./pda.js";

const HYDRATE_RETRIES = 5;
const HYDRATE_RETRY_MS = 1_000;
export interface PlayerSnapshot {
  readonly seatIndex: number;
  readonly address: PublicKey;
  readonly authority: PublicKey;
  readonly state: PlayerStateAccount;
}

export interface BaseSnapshot {
  readonly seatIndex: number;
  readonly address: PublicKey;
  readonly state: BaseAccount;
}

export interface RoomSnapshot {
  readonly roomId: bigint | null;
  readonly roomAddress: PublicKey;
  readonly room: RoomAccount | null;
  /** Decoded `PlayerState` accounts keyed by seat index (`0..5`). */
  readonly players: ReadonlyMap<number, PlayerSnapshot>;
  /** Decoded `Base` accounts keyed by seat index (`0..5`). */
  readonly bases: ReadonlyMap<number, BaseSnapshot>;
  readonly slot: number;
  readonly updatedKind: "initial" | "room" | "player" | "base";
  readonly updatedAddress: PublicKey;
  readonly timestampMs: number;
}

export interface SubscribeRoomOptions {
  /** Direct ER `Connection` (with WebSocket endpoint). */
  connection?: Connection;
  /** `ConnectionManager` whose `.er` connection is used when `connection` is omitted. */
  connections?: ConnectionManager;
  commitment?: Commitment;
  programId?: PublicKey;
  /** Emit an initial decoded snapshot after hydrating existing accounts. Defaults to `true`. */
  emitInitial?: boolean;
  /** Optional error callback for decode or initial-fetch errors. */
  onError?: (error: unknown) => void;
}

export type UnsubscribeFn = () => Promise<void>;

/**
 * Fetches a one-shot decoded snapshot of a room plus all occupied `PlayerState`
 * and `Base` accounts from the given connection.
 */
export async function fetchRoomSnapshot(
  connection: Connection,
  roomIdOrAddress: U64Input | PublicKey,
  options: { commitment?: Commitment; programId?: PublicKey } = {},
): Promise<RoomSnapshot> {
  const programId = options.programId ?? SNATCHERS_PROGRAM_ID;
  const commitment = options.commitment ?? "confirmed";
  const roomAddress = resolveRoomAddress(roomIdOrAddress, programId);
  const initialRoomId = roomIdOrAddress instanceof PublicKey ? null : toU64BigInt(roomIdOrAddress);

  const roomResp = await connection.getAccountInfoAndContext(roomAddress, commitment);
  const room = roomResp.value ? decodeRoom(roomResp.value.data) : null;
  const players = new Map<number, PlayerSnapshot>();
  const bases = new Map<number, BaseSnapshot>();
  let slot = roomResp.context.slot;

  if (room) {
    const seats = getOccupiedSeats(roomAddress, room, programId);
    const pubkeys = seats.flatMap((seat) => [seat.playerAddress, seat.baseAddress]);
    if (pubkeys.length > 0) {
      const multi = await connection.getMultipleAccountsInfoAndContext(pubkeys, commitment);
      slot = Math.max(slot, multi.context.slot);
      for (let i = 0; i < seats.length; i++) {
        const seat = seats[i]!;
        const playerInfo = multi.value[i * 2];
        const baseInfo = multi.value[i * 2 + 1];
        if (playerInfo) {
          players.set(seat.seatIndex, {
            seatIndex: seat.seatIndex,
            address: seat.playerAddress,
            authority: seat.authority,
            state: decodePlayerState(playerInfo.data),
          });
        }
        if (baseInfo) {
          bases.set(seat.seatIndex, {
            seatIndex: seat.seatIndex,
            address: seat.baseAddress,
            state: decodeBase(baseInfo.data),
          });
        }
      }
    }
  }

  return {
    roomId: room ? BigInt(room.id.toString(10)) : initialRoomId,
    roomAddress,
    room,
    players,
    bases,
    slot,
    updatedKind: "initial",
    updatedAddress: roomAddress,
    timestampMs: Date.now(),
  };
}

/**
 * Subscribes to `Room` plus every occupied `PlayerState` and `Base` account of the
 * room on the ER WebSocket and invokes `cb` with decoded `RoomSnapshot` updates.
 * Automatically attaches listeners for newly joined seats as `Room.players` grows.
 * Returns an idempotent `unsubscribe` function.
 */
export function subscribeRoom(
  roomIdOrAddress: U64Input | PublicKey,
  cb: (snapshot: RoomSnapshot) => void,
  options: SubscribeRoomOptions = {},
): UnsubscribeFn {
  const programId = options.programId ?? SNATCHERS_PROGRAM_ID;
  const commitment = options.commitment ?? options.connections?.commitment ?? "confirmed";
  const connection =
    options.connection ??
    options.connections?.er ??
    new Connection(DEFAULT_ER_RPC_URL, {
      wsEndpoint: DEFAULT_ER_WS_URL,
      commitment,
    });

  const roomAddress = resolveRoomAddress(roomIdOrAddress, programId);
  let roomId: bigint | null =
    roomIdOrAddress instanceof PublicKey ? null : toU64BigInt(roomIdOrAddress);

  let closed = false;
  let roomState: RoomAccount | null = null;
  let latestSlot = 0;

  const players = new Map<number, PlayerSnapshot>();
  const bases = new Map<number, BaseSnapshot>();
  const listenerIds = new Map<string, number>();

  const emit = (
    updatedKind: RoomSnapshot["updatedKind"],
    updatedAddress: PublicKey,
    slot: number,
  ): void => {
    if (closed) return;
    latestSlot = Math.max(latestSlot, slot);
    cb({
      roomId: roomState ? BigInt(roomState.id.toString(10)) : roomId,
      roomAddress,
      room: roomState,
      players: new Map(players),
      bases: new Map(bases),
      slot: latestSlot,
      updatedKind,
      updatedAddress,
      timestampMs: Date.now(),
    });
  };

  const reportError = (err: unknown): void => {
    if (options.onError) {
      options.onError(err);
    }
  };

  // Last slot applied per account. A late HTTP read must never overwrite a newer WebSocket update.
  const appliedSlot = new Map<string, number>();
  const isNewer = (address: PublicKey, slot: number): boolean => {
    const key = address.toBase58();
    if ((appliedSlot.get(key) ?? -1) > slot) return false;
    appliedSlot.set(key, slot);
    return true;
  };

  const subscribeAccount = (
    address: PublicKey,
    handler: (info: AccountInfo<Buffer>, context: Context) => void,
  ): boolean => {
    const key = address.toBase58();
    if (closed || listenerIds.has(key)) {
      return false;
    }
    const subId = connection.onAccountChange(address, handler, commitment);
    listenerIds.set(key, subId);
    return true;
  };

  const ensureSeatSubscriptions = (
    room: RoomAccount,
  ): {
    newSeats: ReturnType<typeof getOccupiedSeats>;
  } => {
    const occupied = getOccupiedSeats(roomAddress, room, programId);
    const newSeats: typeof occupied = [];

    for (const seat of occupied) {
      const addedPlayer = subscribeAccount(seat.playerAddress, (info, ctx) => {
        try {
          if (!isNewer(seat.playerAddress, ctx.slot)) return;
          players.set(seat.seatIndex, {
            seatIndex: seat.seatIndex,
            address: seat.playerAddress,
            authority: seat.authority,
            state: decodePlayerState(info.data),
          });
          emit("player", seat.playerAddress, ctx.slot);
        } catch (err) {
          reportError(err);
        }
      });

      const addedBase = subscribeAccount(seat.baseAddress, (info, ctx) => {
        try {
          if (!isNewer(seat.baseAddress, ctx.slot)) return;
          bases.set(seat.seatIndex, {
            seatIndex: seat.seatIndex,
            address: seat.baseAddress,
            state: decodeBase(info.data),
          });
          emit("base", seat.baseAddress, ctx.slot);
        } catch (err) {
          reportError(err);
        }
      });

      if (addedPlayer || addedBase) {
        newSeats.push(seat);
      }
    }

    return { newSeats };
  };

  const hydrateSeats = async (
    seats: ReturnType<typeof getOccupiedSeats>,
    attempt = 0,
  ): Promise<number> => {
    if (closed || seats.length === 0) return latestSlot;
    const pubkeys = seats.flatMap((seat) => [seat.playerAddress, seat.baseAddress]);
    const multi = await connection.getMultipleAccountsInfoAndContext(pubkeys, commitment);
    if (closed) return latestSlot;
    const readSlot = multi.context.slot;
    const missing: typeof seats = [];

    for (let i = 0; i < seats.length; i++) {
      const seat = seats[i]!;
      const playerInfo = multi.value[i * 2];
      const baseInfo = multi.value[i * 2 + 1];
      if (!playerInfo || !baseInfo) missing.push(seat);
      if (playerInfo && isNewer(seat.playerAddress, readSlot)) {
        players.set(seat.seatIndex, {
          seatIndex: seat.seatIndex,
          address: seat.playerAddress,
          authority: seat.authority,
          state: decodePlayerState(playerInfo.data),
        });
      }
      if (baseInfo && isNewer(seat.baseAddress, readSlot)) {
        bases.set(seat.seatIndex, {
          seatIndex: seat.seatIndex,
          address: seat.baseAddress,
          state: decodeBase(baseInfo.data),
        });
      }
    }
    // A seat account created just before its WebSocket subscription became active can stay
    // quiet. Re-read missing accounts a few times instead of waiting for their next change.
    if (missing.length > 0 && attempt < HYDRATE_RETRIES) {
      setTimeout(() => {
        void hydrateSeats(missing, attempt + 1)
          .then((slot) => {
            if (!closed) emit("room", roomAddress, slot);
          })
          .catch(reportError);
      }, HYDRATE_RETRY_MS);
    }
    return readSlot;
  };

  subscribeAccount(roomAddress, (info, ctx) => {
    try {
      if (!isNewer(roomAddress, ctx.slot)) return;
      const decoded = decodeRoom(info.data);
      roomState = decoded;
      roomId = BigInt(decoded.id.toString(10));
      const { newSeats } = ensureSeatSubscriptions(decoded);
      emit("room", roomAddress, ctx.slot);
      if (newSeats.length > 0) {
        void hydrateSeats(newSeats)
          .then((hydratedSlot) => {
            if (!closed) {
              emit("room", roomAddress, hydratedSlot);
            }
          })
          .catch(reportError);
      }
    } catch (err) {
      reportError(err);
    }
  });

  void (async () => {
    try {
      const roomResp = await connection.getAccountInfoAndContext(roomAddress, commitment);
      if (closed) return;

      let slot = roomResp.context.slot;
      if (roomResp.value && isNewer(roomAddress, slot)) {
        const decoded = decodeRoom(roomResp.value.data);
        roomState = decoded;
        roomId = BigInt(decoded.id.toString(10));
        const { newSeats } = ensureSeatSubscriptions(decoded);
        if (newSeats.length > 0) {
          slot = Math.max(slot, await hydrateSeats(newSeats));
        }
      }

      if (!closed && options.emitInitial !== false) {
        emit("initial", roomAddress, slot);
      }
    } catch (err) {
      reportError(err);
    }
  })();

  return async () => {
    if (closed) return;
    closed = true;
    const ids = [...listenerIds.values()];
    listenerIds.clear();
    await Promise.allSettled(ids.map((id) => connection.removeAccountChangeListener(id)));
  };
}
