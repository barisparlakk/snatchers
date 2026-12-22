import { SEAT_ORDER, freeSeats } from "bots";
import {
  ConnectionManager,
  DEFAULT_MIN_SESSION_REMAINING_SECONDS,
  buildCreateRoomIx,
  buildJoinRoomIx,
  createKeypairSigner,
  ensureSession,
  fetchConfig,
  fetchRoom,
  findRoomPda,
  getRoomStateName,
  isSeatOccupied,
  loadSession,
  sendAndConfirm,
  type GameSession,
  type SessionStorage,
} from "sdk";
import { Keypair, type PublicKey } from "@solana/web3.js";

/** Steps shown in the guest progress UI, in order. */
export type GuestStep = "burner" | "funding" | "session" | "room" | "done";

export interface GuestProgress {
  step: GuestStep;
  /** Short user-facing text for the current step. */
  label: string;
}

export const GUEST_STEP_LABELS: Record<GuestStep, string> = {
  burner: "Creating your guest key",
  funding: "Getting devnet SOL",
  session: "Opening a game session",
  room: "Opening a room with bots",
  done: "Entering the depot",
};

export const BURNER_STORAGE_KEY = "snatchers:guest-burner";

/**
 * What the burner pays for each step, fees included. Measured on devnet with program upgrade #6
 * and rounded up. Delegation is most of it, and MagicBlock keeps nearly all of that, so every round
 * of six seats costs about one 0.05 SOL faucet drip.
 */
export const GUEST_COSTS = {
  createAndJoin: 4_770_000,
  sessionToken: 735_000,
  /** Moves are free on the ER; this only keeps the session key's account alive. */
  sessionTopUp: 500_000,
  /** Delegating one seat: its player and its base. */
  delegateSeat: 6_570_000,
  delegateRoom: 2_980_000,
  /** Taking a seat in a room that already exists. */
  joinRoom: 2_610_000,
  /** Minting one creature as an NFT, paid after the round. */
  cashOut: 2_940_000,
  /** The burner must stay rent-exempt, plus a few signatures. */
  reserve: 400_000,
} as const;

/** Lamports the burner needs to open a room of `maxPlayers` seats and start its round. */
export function requiredGuestLamports(maxPlayers: number, hasSession: boolean): number {
  return (
    GUEST_COSTS.createAndJoin +
    (hasSession ? 0 : GUEST_COSTS.sessionToken + GUEST_COSTS.sessionTopUp) +
    GUEST_COSTS.delegateSeat * maxPlayers +
    GUEST_COSTS.delegateRoom +
    GUEST_COSTS.reserve
  );
}

/**
 * Seats in a guest room. One faucet drip pays for five and leaves enough to cash out a creature;
 * a sixth seat would use that up.
 */
export const GUEST_ROOM_SEATS = 5;

/** Devnet ER slot duration (S-SP1); a room stores it to convert durations into slots. */
export const DEVNET_ER_MS_PER_SLOT = 10;

export interface GuestOnboardingOptions {
  connections: ConnectionManager;
  /** Faucet service base URL, e.g. `process.env.NEXT_PUBLIC_FAUCET_URL`. */
  faucetUrl: string | undefined;
  onProgress?: (progress: GuestProgress) => void;
  storage?: SessionStorage;
  fetchImpl?: typeof fetch;
  msPerSlot?: number;
  /** Seats in the room, default `GUEST_ROOM_SEATS`. The guest pays the delegation of every seat. */
  maxPlayers?: number;
  /** Seat the creator takes, default the first of `SEAT_ORDER`. Bots fill the others. */
  baseIdx?: number;
  fundingTimeoutMs?: number;
  pollIntervalMs?: number;
}

export interface GuestOnboardingResult {
  burner: Keypair;
  session: GameSession;
  roomId: bigint;
  room: PublicKey;
}

export class GuestOnboardingError extends Error {
  constructor(
    readonly step: GuestStep,
    message: string,
    readonly cause?: unknown,
    /** Seconds until the faucet accepts this guest again. Set when it answered 429. */
    readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "GuestOnboardingError";
  }
}

function browserStorage(): SessionStorage | undefined {
  try {
    return (globalThis as { localStorage?: SessionStorage }).localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** Loads the guest burner from storage or creates one. Storage failures fall back to a page-only key. */
export function loadOrCreateBurner(
  storage: SessionStorage | undefined = browserStorage(),
): Keypair {
  try {
    const raw = storage?.getItem(BURNER_STORAGE_KEY);
    if (raw) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
  } catch {
    // Corrupt or unreadable entry: replace it below.
  }
  const burner = Keypair.generate();
  try {
    storage?.setItem(BURNER_STORAGE_KEY, JSON.stringify(Array.from(burner.secretKey)));
  } catch {
    // Private browsing: the burner lives for this page only.
  }
  return burner;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function ensureFunded(
  burner: PublicKey,
  required: number,
  options: GuestOnboardingOptions,
): Promise<void> {
  const balance = () => options.connections.withL1Fallback((conn) => conn.getBalance(burner));
  const before = await balance();
  if (before >= required) return;
  if (!options.faucetUrl) {
    throw new GuestOnboardingError(
      "funding",
      "The faucet URL is not configured (NEXT_PUBLIC_FAUCET_URL)",
    );
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${options.faucetUrl.replace(/\/$/, "")}/faucet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pubkey: burner.toBase58() }),
  });
  let body: { error?: string; retryAfterSec?: number; amountLamports?: number } = {};
  try {
    body = ((await response.json()) as typeof body | null) ?? {};
  } catch {
    // Not JSON: the status code is all there is.
  }
  if (!response.ok) {
    throw new GuestOnboardingError(
      "funding",
      `Faucet refused the request: ${body.error ?? `HTTP ${response.status}`}`,
      undefined,
      body.retryAfterSec,
    );
  }
  if (body.amountLamports !== undefined && before + body.amountLamports < required) {
    throw new GuestOnboardingError(
      "funding",
      `This room needs ${required} lamports, more than one faucet drip provides`,
    );
  }

  const deadline = Date.now() + (options.fundingTimeoutMs ?? 20_000);
  while (Date.now() < deadline) {
    if ((await balance()) >= required) return;
    await sleep(options.pollIntervalMs ?? 500);
  }
  throw new GuestOnboardingError("funding", "Devnet SOL did not arrive in time");
}

/** Creator of room `roomId`, or null. Polls briefly, because a failed send may still land. */
async function findRoomCreator(
  roomId: bigint,
  options: GuestOnboardingOptions,
): Promise<PublicKey | null> {
  for (let poll = 0; poll < 4; poll++) {
    if (poll > 0) await sleep(options.pollIntervalMs ?? 500);
    const room = await options.connections.withL1Fallback((conn) => fetchRoom(conn, roomId));
    if (room) return room.creator;
  }
  return null;
}

/**
 * Creates a bot-filled room and joins it in one transaction signed by the burner. The room id
 * comes from Config, so a concurrent creator can take it first. Only that case is retried, with a
 * fresh id: a transaction that landed without a confirmation must not open a second room.
 */
async function createGuestRoom(
  burner: Keypair,
  options: GuestOnboardingOptions,
): Promise<{ roomId: bigint; room: PublicKey }> {
  const signer = createKeypairSigner(burner);
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const config = await options.connections.withL1Fallback((conn) => fetchConfig(conn));
    if (!config)
      throw new GuestOnboardingError("room", "The game is not initialised on this cluster");
    const roomId = BigInt(config.nextRoomId.toString());
    const create = buildCreateRoomIx({
      creator: burner.publicKey,
      roomId,
      maxPlayers: options.maxPlayers ?? GUEST_ROOM_SEATS,
      fillWithBots: true,
      msPerSlot: options.msPerSlot ?? DEVNET_ER_MS_PER_SLOT,
    });
    const room = create.keys[2]!.pubkey;
    const join = buildJoinRoomIx({
      authority: burner.publicKey,
      room,
      baseIdx: options.baseIdx ?? SEAT_ORDER[0]!,
    });
    try {
      await sendAndConfirm({
        connections: options.connections,
        layer: "l1",
        signer,
        instructions: [create, join],
      });
      return { roomId, room };
    } catch (err) {
      lastError = err;
      const creator = await findRoomCreator(roomId, options);
      if (!creator) break;
      if (creator.equals(burner.publicKey)) return { roomId, room };
    }
  }
  throw new GuestOnboardingError("room", "Could not open a room", lastError);
}

/**
 * Guest flow: burner key, devnet SOL from the faucet, a session key and a bot room. Everything is
 * signed by the burner in the page, so the player never sees a wallet prompt. Navigate to
 * `/play/${roomId}` with the result. The burner is the room creator, so `/play` must run
 * `runGuestLobby` with it: only the creator can delegate the seats and start the round.
 */
export async function startGuestSession(
  options: GuestOnboardingOptions,
): Promise<GuestOnboardingResult> {
  const { burner, session } = await openGuestWallet(options, (hasSession) =>
    requiredGuestLamports(options.maxPlayers ?? GUEST_ROOM_SEATS, hasSession),
  );

  options.onProgress?.({ step: "room", label: GUEST_STEP_LABELS.room });
  let opened: { roomId: bigint; room: PublicKey };
  try {
    opened = await createGuestRoom(burner, options);
  } catch (err) {
    if (err instanceof GuestOnboardingError) throw err;
    throw new GuestOnboardingError("room", "Could not open a room", err);
  }

  options.onProgress?.({ step: "done", label: GUEST_STEP_LABELS.done });
  return { burner, session, ...opened };
}

/**
 * Seats the guest in an existing lobby, on the best free base. A guest who already sits there gets
 * their seat back, so this is also how a reloaded page returns to its round.
 */
export async function joinGuestRoom(
  roomId: bigint,
  options: GuestOnboardingOptions,
): Promise<GuestOnboardingResult> {
  const [room] = findRoomPda(roomId);
  const readRoom = async () => {
    const state = await options.connections.withL1Fallback((conn) => fetchRoom(conn, room));
    if (!state) throw new GuestOnboardingError("room", `Room ${roomId} does not exist`);
    return state;
  };
  const seatedKey = loadOrCreateBurner(options.storage ?? browserStorage()).publicKey;
  let state = await readRoom();
  const isSeated = () => state.players.some((key) => key.equals(seatedKey));
  const isOpen = () =>
    state.delegatedPlayers === 0 &&
    getRoomStateName(state.state) === "lobby" &&
    state.players.filter(isSeatOccupied).length < state.maxPlayers;
  if (!isSeated() && !isOpen()) {
    throw new GuestOnboardingError("room", "This round has already started or is full");
  }

  const { burner, session } = await openGuestWallet(options, (hasSession) =>
    isSeated() && hasSession
      ? 0
      : (isSeated() ? 0 : GUEST_COSTS.joinRoom) +
        (hasSession ? 0 : GUEST_COSTS.sessionToken + GUEST_COSTS.sessionTopUp) +
        GUEST_COSTS.reserve,
  );
  options.onProgress?.({ step: "room", label: "Taking a seat" });
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    state = await readRoom();
    if (isSeated()) {
      options.onProgress?.({ step: "done", label: GUEST_STEP_LABELS.done });
      return { burner, session, roomId, room };
    }
    if (!isOpen()) break;
    const baseIdx = freeSeats(state.players)[0]!;
    try {
      await sendAndConfirm({
        connections: options.connections,
        layer: "l1",
        signer: createKeypairSigner(burner),
        instructions: [buildJoinRoomIx({ authority: burner.publicKey, room, baseIdx })],
      });
    } catch (err) {
      // Somebody else can take the same base first. Read the room again and pick another.
      lastError = err;
    }
  }
  state = await readRoom();
  if (!isSeated()) {
    throw new GuestOnboardingError(
      "room",
      isOpen() ? "Could not take a seat in this room" : "The round started before you got a seat",
      lastError,
    );
  }
  options.onProgress?.({ step: "done", label: GUEST_STEP_LABELS.done });
  return { burner, session, roomId, room };
}

/** The part every guest needs first: a burner, enough devnet SOL and a session key. */
async function openGuestWallet(
  options: GuestOnboardingOptions,
  requiredLamports: (hasSession: boolean) => number,
): Promise<{ burner: Keypair; session: GameSession }> {
  const report = (step: GuestStep) =>
    options.onProgress?.({ step, label: GUEST_STEP_LABELS[step] });
  const storage = options.storage ?? browserStorage();

  report("burner");
  const burner = loadOrCreateBurner(storage);

  report("funding");
  try {
    const stored = loadSession(burner.publicKey, storage);
    const hasSession =
      stored !== null &&
      stored.validUntil - Date.now() / 1000 >= DEFAULT_MIN_SESSION_REMAINING_SECONDS;
    await ensureFunded(burner.publicKey, requiredLamports(hasSession), options);
  } catch (err) {
    if (err instanceof GuestOnboardingError) throw err;
    throw new GuestOnboardingError("funding", "Could not reach the faucet or RPC", err);
  }

  report("session");
  let session: GameSession;
  try {
    session = await ensureSession({
      connections: options.connections,
      authority: createKeypairSigner(burner),
      storage,
      topUpLamports: GUEST_COSTS.sessionTopUp,
    });
  } catch (err) {
    throw new GuestOnboardingError("session", "Could not open a game session", err);
  }
  return { burner, session };
}
