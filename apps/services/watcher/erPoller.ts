import {
  decodeBase,
  decodePlayerState,
  decodeRoom,
  getOccupiedSeats,
  getRoomStateName,
  type BaseSnapshot,
  type ConnectionManager,
  type OccupiedSeat,
  type PlayerSnapshot,
  type RoomAccount,
  type RoomSnapshot,
} from "sdk";
import type { SdkPublicKey } from "./config.js";
import type { HealthConnectionState } from "./health.js";

/** RPC limit of one `getMultipleAccounts` call. A full room has 13 accounts. */
const MAX_ACCOUNTS_PER_REQUEST = 100;
const REQUEST_TIMEOUT_MS = 10_000;
const MIN_PAUSE_MS = 100;
/** Rooms in which nothing is played are read less often, in multiples of `pollMs`. */
const LOBBY_POLL_FACTOR = 3;
const QUIET_POLL_FACTOR = 5;

interface RpcAccount {
  /** Base64 text and the name of the encoding. */
  readonly data: readonly [string, string];
}

interface RpcAccounts {
  readonly context: { readonly slot: number };
  readonly value: ReadonlyArray<RpcAccount | null>;
}

/** The request function behind every `Connection` method. */
interface RpcClient {
  _rpcRequest(
    method: string,
    args: unknown[],
  ): Promise<{ readonly error?: { readonly message?: string }; readonly result?: RpcAccounts }>;
}

interface PolledRoom {
  readonly roomId: bigint;
  readonly address: SdkPublicKey;
  seats: readonly OccupiedSeat[];
  /** Room, then player and base of each seat. */
  keys: string[];
  /** Base64 of each account at the last read, to skip what did not change. */
  data: Array<string | null>;
  snapshot: RoomSnapshot | null;
  /** The last read held an account that cannot be decoded. */
  broken: boolean;
  slot: number | null;
  readAtMs: number | null;
  nextReadAtMs: number;
}

export interface ErRoomPollerOptions {
  readonly connections: ConnectionManager;
  readonly programId: SdkPublicKey;
  readonly pollMs: number;
  /**
   * Called when anything in the room changed. All accounts of a snapshot are from the same slot.
   * `sinceSlot` is the slot of the read before, or `null` on the first one.
   */
  readonly onSnapshot: (roomId: bigint, snapshot: RoomSnapshot, sinceSlot: number | null) => void;
  readonly onDecodeError: (roomId: bigint, error: unknown) => void;
  readonly onRequest?: () => void;
  readonly onConnectionState?: (state: HealthConnectionState, error?: unknown) => void;
  readonly now?: () => number;
}

/** Lets waiting requests of the faucet run between two expensive steps. */
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`ER read timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads all live rooms on the ER with one request per second. A subscription sends one message per
 * player move, up to 60 per second and room, and nothing in the results depends on a single move.
 * The cost of polling does not grow with the move rate. An account is decoded only if its bytes
 * changed, and the addresses of the seats are derived once per room.
 */
export class ErRoomPoller {
  private readonly options: ErRoomPollerOptions;
  private readonly now: () => number;
  private readonly rooms = new Map<bigint, PolledRoom>();
  private queue: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stopped = false;

  constructor(options: ErRoomPollerOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
  }

  /** Reads the rooms that are due in the background until `stop()`. */
  start(): void {
    if (this.running || this.stopped) return;
    this.running = true;
    this.schedule(0);
  }

  /** Resolves when the request that is under way has ended. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.rooms.clear();
    await this.queue;
  }

  /** Follows a room. The first read starts right away. */
  watch(roomId: bigint, address: SdkPublicKey): void {
    if (this.stopped || this.rooms.has(roomId)) return;
    this.rooms.set(roomId, {
      roomId,
      address,
      seats: [],
      keys: [address.toBase58()],
      data: [],
      snapshot: null,
      broken: false,
      slot: null,
      readAtMs: null,
      nextReadAtMs: 0,
    });
    void this.enqueue(() => [...this.rooms.values()].filter((room) => room.readAtMs === null));
  }

  unwatch(roomId: bigint): void {
    this.rooms.delete(roomId);
  }

  isWatching(roomId: bigint): boolean {
    return this.rooms.has(roomId);
  }

  /** The last read, with the slot of that read even if nothing had changed in it. */
  getSnapshot(roomId: bigint): RoomSnapshot | null {
    const room = this.rooms.get(roomId);
    if (!room?.snapshot || room.broken) return null;
    return { ...room.snapshot, slot: room.slot ?? room.snapshot.slot };
  }

  /** Reads every followed room now, due or not. */
  pollAll(): Promise<void> {
    return this.enqueue(() => [...this.rooms.values()]);
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      const startedAtMs = this.now();
      void this.enqueue(() =>
        [...this.rooms.values()].filter((room) => room.nextReadAtMs <= startedAtMs),
      ).then(() => {
        const elapsedMs = this.now() - startedAtMs;
        this.schedule(Math.max(MIN_PAUSE_MS, this.options.pollMs - elapsedMs));
      });
    }, delayMs);
  }

  /** One request at a time, so an answer can never overtake a newer one. */
  private enqueue(select: () => PolledRoom[]): Promise<void> {
    this.queue = this.queue.then(() => this.read(select()));
    return this.queue;
  }

  private async read(rooms: readonly PolledRoom[]): Promise<void> {
    try {
      // A room whose seats are new needs a second read, so that all its accounts share one slot.
      const reseated = await this.readRooms(rooms);
      if (reseated.length > 0) await this.readRooms(reseated);
    } catch (err) {
      this.options.onConnectionState?.("disconnected", err);
    }
  }

  /** Returns the rooms whose seats changed. */
  private async readRooms(rooms: readonly PolledRoom[]): Promise<PolledRoom[]> {
    const reseated: PolledRoom[] = [];
    for (let start = 0; start < rooms.length; ) {
      const batch: PolledRoom[] = [];
      const keys: string[] = [];
      while (start < rooms.length) {
        const room = rooms[start]!;
        if (keys.length + room.keys.length > MAX_ACCOUNTS_PER_REQUEST) break;
        batch.push(room);
        keys.push(...room.keys);
        start++;
      }

      const { context, value } = await this.request(keys);
      if (this.stopped) return [];
      this.options.onConnectionState?.("connected");
      let offset = 0;
      for (const room of batch) {
        const data = value
          .slice(offset, offset + room.keys.length)
          .map((account) => account?.data[0] ?? null);
        offset += room.keys.length;
        if (this.rooms.get(room.roomId) !== room) continue;
        if (await this.apply(room, data, context.slot)) reseated.push(room);
      }
    }
    return reseated;
  }

  /** Plain JSON-RPC: the response checks of web3.js cost more than all the decoding here. */
  private async request(keys: readonly string[]): Promise<RpcAccounts> {
    const { connections } = this.options;
    this.options.onRequest?.();
    return withTimeout(
      connections.withErFallback(async (conn) => {
        const response = await (conn as unknown as RpcClient)._rpcRequest("getMultipleAccounts", [
          keys,
          { commitment: connections.commitment, encoding: "base64" },
        ]);
        if (response.error || !response.result) {
          throw new Error(
            `getMultipleAccounts failed: ${response.error?.message ?? "empty response"}`,
          );
        }
        return response.result;
      }),
      REQUEST_TIMEOUT_MS,
    );
  }

  /** Applies one read of a room. Returns `true` when its seats changed and it must be read again. */
  private async apply(
    room: PolledRoom,
    data: Array<string | null>,
    slot: number,
  ): Promise<boolean> {
    const previous = room.data;
    const isFirst = room.readAtMs === null || room.keys.length !== previous.length;
    if (!isFirst && data.every((bytes, index) => bytes === previous[index])) {
      this.noteRead(room, slot);
      return false;
    }

    try {
      const roomBytes = data[0] ?? null;
      let account: RoomAccount | null = null;
      if (roomBytes !== null) {
        account =
          roomBytes === previous[0] && room.snapshot?.room
            ? room.snapshot.room
            : decodeRoom(Buffer.from(roomBytes, "base64"));
        if (!hasSeats(room.seats, account)) {
          room.seats = getOccupiedSeats(room.address, account, this.options.programId);
          room.keys = [
            room.address,
            ...room.seats.flatMap((seat) => [seat.playerAddress, seat.baseAddress]),
          ].map((key) => key.toBase58());
          room.data = [];
          await yieldToEventLoop();
          return true;
        }
      }
      this.publish(room, account, data, slot);
    } catch (err) {
      room.data = data;
      room.broken = true;
      this.noteRead(room, slot);
      this.options.onDecodeError(room.roomId, err);
    }
    return false;
  }

  private publish(
    room: PolledRoom,
    account: RoomAccount | null,
    data: Array<string | null>,
    slot: number,
  ): void {
    const last = room.broken ? null : room.snapshot;
    const players = new Map<number, PlayerSnapshot>();
    const bases = new Map<number, BaseSnapshot>();
    if (account) {
      for (const [index, { seatIndex, authority, ...seat }] of room.seats.entries()) {
        const playerBytes = data[1 + index * 2] ?? null;
        const baseBytes = data[2 + index * 2] ?? null;
        if (playerBytes !== null) {
          const known = playerBytes === room.data[1 + index * 2] && last?.players.get(seatIndex);
          players.set(
            seatIndex,
            known || {
              seatIndex,
              authority,
              address: seat.playerAddress,
              state: decodePlayerState(Buffer.from(playerBytes, "base64")),
            },
          );
        }
        if (baseBytes !== null) {
          const known = baseBytes === room.data[2 + index * 2] && last?.bases.get(seatIndex);
          bases.set(
            seatIndex,
            known || {
              seatIndex,
              address: seat.baseAddress,
              state: decodeBase(Buffer.from(baseBytes, "base64")),
            },
          );
        }
      }
    }

    const sinceSlot = room.slot;
    room.data = data;
    room.broken = false;
    room.snapshot = {
      roomId: room.roomId,
      roomAddress: room.address,
      room: account,
      players,
      bases,
      slot,
      updatedKind: sinceSlot === null ? "initial" : "room",
      updatedAddress: room.address,
      timestampMs: this.now(),
    };
    this.noteRead(room, slot);
    this.options.onSnapshot(room.roomId, room.snapshot, sinceSlot);
  }

  private noteRead(room: PolledRoom, slot: number): void {
    room.slot = slot;
    room.readAtMs = this.now();
    const account = room.broken ? null : room.snapshot?.room;
    const state = account ? getRoomStateName(account.state) : null;
    const factor =
      state === "running" ? 1 : state === "lobby" ? LOBBY_POLL_FACTOR : QUIET_POLL_FACTOR;
    // A timer that fires a little early must not skip a whole round.
    room.nextReadAtMs = room.readAtMs + this.options.pollMs * (factor - 0.5);
  }
}

function hasSeats(seats: readonly OccupiedSeat[], room: RoomAccount): boolean {
  let index = 0;
  for (const [seatIndex, authority] of room.players.entries()) {
    const seat = seats[index];
    if (seat?.seatIndex === seatIndex) {
      if (!seat.authority.equals(authority)) return false;
      index++;
    } else if (authority.toBytes().some((byte) => byte !== 0)) {
      return false;
    }
  }
  return index === seats.length;
}
