import {
  ConnectionManager,
  buildDelegateBaseIx,
  buildDelegatePlayerIx,
  buildDelegateRoomIx,
  buildScheduleCrankIx,
  buildStartRoundIx,
  createKeypairSigner,
  fetchRoom,
  findRoomPda,
  getOccupiedSeats,
  getRoomStateName,
  getSeatAccounts,
  SNATCHERS_PROGRAM_ID,
  sendAndConfirm,
  type RoomAccount,
} from "sdk";
import { MIN_PLAYERS } from "shared";
import type { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

/** Lobby phases in order. */
export type GuestLobbyStep = "waiting" | "delegating" | "starting" | "running";

export interface GuestLobbyProgress {
  step: GuestLobbyStep;
  seats: number;
  maxPlayers: number;
}

export interface GuestLobbyOptions {
  connections: ConnectionManager;
  /** The guest burner. It must be the room creator. */
  burner: Keypair;
  roomId: bigint;
  /** ER validator to delegate to. Defaults to the SDK's devnet-eu validator. */
  validator?: PublicKey;
  /**
   * Start with fewer than `maxPlayers` seats, but at least `MIN_PLAYERS`, after this long.
   * Default 20 s.
   */
  startShortAfterMs?: number;
  /** Give up when fewer than `MIN_PLAYERS` seats are taken after this long. Default 2 minutes. */
  waitTimeoutMs?: number;
  /** While this returns true, a room with free seats waits for friends however long it takes. */
  isHeld?: () => boolean;
  /** Set to false only on a local ER without the VRF oracle and Hydra. */
  useOracleAndCrank?: boolean;
  onProgress?: (progress: GuestLobbyProgress) => void;
  signal?: AbortSignal;
  pollIntervalMs?: number;
}

export class GuestLobbyError extends Error {
  constructor(
    readonly step: GuestLobbyStep,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "GuestLobbyError";
  }
}

/**
 * Whether the bell has rung and the room is back on L1. The L1 copy of a round that is still on the
 * rollup says "lobby".
 */
export function isRoundOver(room: RoomAccount): boolean {
  return ["settling", "ended", "settled"].includes(getRoomStateName(room.state));
}

/** Two seats (four delegations) fit in one transaction, with room for `delegate_room` as well. */
const SEATS_PER_TRANSACTION = 2;
/** How long the ER may take to pick up freshly delegated accounts. */
const ER_HYDRATION_TIMEOUT_MS = 30_000;

/**
 * Runs the creator's part of a guest room, from lobby to live round: waits for the seats, delegates
 * every player, base and the room to the ER, sends `start_round` and schedules the Hydra crank.
 *
 * Run it in the page that holds the burner, right after `/play/${roomId}` opens: the program
 * accepts these instructions from the room creator only. It reads the chain before every step, so
 * after a reload you can call it again and it continues where it stopped. Once the first seat is
 * delegated, the round must start within 120 s.
 */
export async function runGuestLobby(options: GuestLobbyOptions): Promise<RoomAccount> {
  const { connections, burner, roomId, signal } = options;
  const creator = burner.publicKey;
  const signer = createKeypairSigner(burner);
  const [room] = findRoomPda(roomId);
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  let step: GuestLobbyStep = "waiting";

  const pause = async () => {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    signal?.throwIfAborted();
  };
  const report = (state: RoomAccount) =>
    options.onProgress?.({
      step,
      seats: getOccupiedSeats(room, state).length,
      maxPlayers: state.maxPlayers,
    });
  const readL1 = async () => {
    const state = await connections.withL1Fallback((conn) => fetchRoom(conn, room));
    if (!state) throw new GuestLobbyError(step, `Room ${roomId} does not exist`);
    if (!state.creator.equals(creator)) {
      throw new GuestLobbyError(step, "Only the room creator can start this room");
    }
    return state;
  };
  const send = (layer: "l1" | "er", instructions: TransactionInstruction[]) =>
    sendAndConfirm({ connections, layer, signer, instructions });

  try {
    signal?.throwIfAborted();

    // The first delegation seals the roster, so a sealed room no longer waits for seats.
    const waitingSince = Date.now();
    let heldUntil = waitingSince;
    let state = await readL1();
    if (isRoundOver(state)) {
      throw new GuestLobbyError(step, "This round is already over");
    }
    report(state);
    while (state.delegatedPlayers === 0 && !state.delegationComplete) {
      const seats = getOccupiedSeats(room, state).length;
      const waited = Date.now() - waitingSince;
      if (seats >= state.maxPlayers) break;
      if (options.isHeld?.()) {
        heldUntil = Date.now();
      } else if (seats >= MIN_PLAYERS) {
        if (waited >= (options.startShortAfterMs ?? 20_000)) break;
      } else if (Date.now() - heldUntil >= (options.waitTimeoutMs ?? 120_000)) {
        throw new GuestLobbyError(step, `Only ${seats} of ${MIN_PLAYERS} required seats filled`);
      }
      await pause();
      state = await readL1();
      report(state);
    }

    if (!state.delegationComplete) {
      step = "delegating";
      report(state);
      const accounts = { creator, room, validator: options.validator };
      const { delegatedPlayers, delegatedBases } = state;
      const perSeat = getOccupiedSeats(room, state)
        .map(({ seatIndex, playerAddress }) => {
          const bit = 1 << seatIndex;
          return [
            ...(delegatedPlayers & bit
              ? []
              : [
                  buildDelegatePlayerIx({ ...accounts, baseIdx: seatIndex, player: playerAddress }),
                ]),
            ...(delegatedBases & bit
              ? []
              : [buildDelegateBaseIx({ ...accounts, baseIdx: seatIndex })]),
          ];
        })
        .filter((instructions) => instructions.length > 0);
      const delegateRoom = buildDelegateRoomIx(accounts);
      if (perSeat.length === 0) await send("l1", [delegateRoom]);
      for (let i = 0; i < perSeat.length; i += SEATS_PER_TRANSACTION) {
        signal?.throwIfAborted();
        const batch = perSeat.slice(i, i + SEATS_PER_TRANSACTION).flat();
        const isLast = i + SEATS_PER_TRANSACTION >= perSeat.length;
        await send("l1", isLast ? [...batch, delegateRoom] : batch);
      }
      state = await readL1();
    }

    step = "starting";
    report(state);
    const useOracleAndCrank = options.useOracleAndCrank ?? true;
    const delegated = [room, ...getSeatAccounts(room, state)];
    const hydrationDeadline = Date.now() + ER_HYDRATION_TIMEOUT_MS;
    for (;;) {
      const infos = await connections.withErFallback((conn) =>
        conn.getMultipleAccountsInfo(delegated),
      );
      if (infos.every((info) => info?.owner.equals(SNATCHERS_PROGRAM_ID))) break;
      if (Date.now() >= hydrationDeadline) {
        throw new GuestLobbyError(step, "The rollup did not pick up the room in time");
      }
      await pause();
    }
    const readEr = async () => {
      const live = await connections.withErFallback((conn) => fetchRoom(conn, room));
      if (!live) throw new GuestLobbyError(step, "The room is missing on the rollup");
      return live;
    };
    let live = await readEr();
    if (getRoomStateName(live.state) === "lobby") {
      await send("er", [buildStartRoundIx({ creator, room, requestVrf: useOracleAndCrank })]);
      live = await readEr();
    }
    if (useOracleAndCrank && getRoomStateName(live.state) === "running" && !live.crankScheduled) {
      await send("er", [buildScheduleCrankIx({ creator, room })]);
      live = await readEr();
    }
    step = "running";
    report(live);
    return live;
  } catch (err) {
    if (err instanceof GuestLobbyError || signal?.aborted) throw err;
    throw new GuestLobbyError(step, `The room failed while ${step}`, err);
  }
}
