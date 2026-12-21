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
  /** `resync` follows a reconnect, an ER endpoint change or a `resync()` call. */
  readonly updatedKind: "initial" | "resync" | "room" | "player" | "base";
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
  /** WebSocket state of the subscribed endpoint. Show "Reconnecting" while it is `disconnected`. */
  onConnectionState?: (state: ConnectionState) => void;
}

export type ConnectionState = "connected" | "disconnected";

export type UnsubscribeFn = () => Promise<void>;

/** Call it to unsubscribe. `resync` re-reads every account and emits one `resync` snapshot. */
export type RoomSubscription = UnsubscribeFn & { resync: () => Promise<void> };

/** The event emitter behind `Connection`. web3.js reconnects by itself but has no public hook. */
interface RpcWebSocket {
  on(event: "open" | "close", listener: () => void): unknown;
  off?(event: "open" | "close", listener: () => void): unknown;
  removeListener?(event: "open" | "close", listener: () => void): unknown;
}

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
 * After a dropped WebSocket reconnects, or the `ConnectionManager` switches its ER endpoint, it
 * reads every account again, because updates sent in between are lost. A second read follows about
 * a second later, so expect two `resync` snapshots. One such read also follows the first connect.
 * Returns an idempotent `unsubscribe` function with a `resync` method.
 */
export function subscribeRoom(
  roomIdOrAddress: U64Input | PublicKey,
  cb: (snapshot: RoomSnapshot) => void,
  options: SubscribeRoomOptions = {},
): RoomSubscription {
  const programId = options.programId ?? SNATCHERS_PROGRAM_ID;
  const commitment = options.commitment ?? options.connections?.commitment ?? "confirmed";
  let connection =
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
    const source = connection;
    const subId = source.onAccountChange(
      address,
      (info, context) => {
        // The previous endpoint can still deliver updates while its listeners are removed.
        if (source === connection) handler(info, context);
      },
      commitment,
    );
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

  const onRoomChange = (info: AccountInfo<Buffer>, ctx: Context): void => {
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
  };

  const load = async (kind: "initial" | "resync"): Promise<boolean> => {
    try {
      const roomResp = await connection.getAccountInfoAndContext(roomAddress, commitment);
      if (closed) return true;

      let slot = roomResp.context.slot;
      if (roomResp.value && isNewer(roomAddress, slot)) {
        const decoded = decodeRoom(roomResp.value.data);
        roomState = decoded;
        roomId = BigInt(decoded.id.toString(10));
        const { newSeats } = ensureSeatSubscriptions(decoded);
        const seats =
          kind === "resync" ? getOccupiedSeats(roomAddress, decoded, programId) : newSeats;
        if (seats.length > 0) {
          slot = Math.max(slot, await hydrateSeats(seats));
        }
      }

      if (!closed && (kind === "resync" || options.emitInitial !== false)) {
        emit(kind, roomAddress, slot);
      }
      return true;
    } catch (err) {
      reportError(err);
      return false;
    }
  };

  let recoveries = 0;
  /**
   * Reads everything after the socket opens, and retries a failed read. The socket opens before
   * web3.js has subscribed, so a read a second later picks up a change made in between. The first
   * connect needs only that later read, because the initial snapshot is already on its way.
   */
  const recover = async (firstConnect = false): Promise<void> => {
    const current = ++recoveries;
    const pause = () => new Promise((resolve) => setTimeout(resolve, HYDRATE_RETRY_MS));
    const isCurrent = () => !closed && current === recoveries;
    if (firstConnect) {
      await pause();
      if (!isCurrent()) return;
    }
    for (let attempt = 0; !(await load("resync")) && attempt < HYDRATE_RETRIES; attempt++) {
      await pause();
      if (!isCurrent()) return;
    }
    if (firstConnect) return;
    await pause();
    if (isCurrent()) await load("resync");
  };

  const removeListeners = async (source: Connection): Promise<void> => {
    const ids = [...listenerIds.values()];
    listenerIds.clear();
    await Promise.allSettled(ids.map((id) => source.removeAccountChangeListener(id)));
  };

  /** Follows the socket of `source`: reports its state and resyncs after a reconnect. */
  const watchSocket = (source: Connection): (() => void) => {
    const socket = (source as unknown as { _rpcWebSocket?: RpcWebSocket })._rpcWebSocket;
    if (!socket) return () => undefined;
    let dropped = false;
    const onOpen = (): void => {
      options.onConnectionState?.("connected");
      void recover(!dropped);
      dropped = false;
    };
    const onClose = (): void => {
      if (dropped) return;
      dropped = true;
      options.onConnectionState?.("disconnected");
    };
    socket.on("open", onOpen);
    socket.on("close", onClose);
    return () => {
      const remove = (socket.off ?? socket.removeListener)?.bind(socket);
      remove?.("open", onOpen);
      remove?.("close", onClose);
    };
  };

  let unwatchSocket = watchSocket(connection);
  subscribeAccount(roomAddress, onRoomChange);
  void load("initial");

  const stopFollowing = options.connection
    ? undefined
    : options.connections?.onErChange((next) => {
        const previous = connection;
        unwatchSocket();
        void removeListeners(previous);
        connection = next;
        unwatchSocket = watchSocket(next);
        subscribeAccount(roomAddress, onRoomChange);
        void recover();
      });

  const unsubscribe = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    stopFollowing?.();
    unwatchSocket();
    await removeListeners(connection);
  };
  return Object.assign(unsubscribe, {
    resync: async (): Promise<void> => {
      if (!closed) await load("resync");
    },
  });
}
