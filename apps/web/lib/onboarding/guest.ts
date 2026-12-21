import {
  ConnectionManager,
  DEFAULT_MIN_SESSION_REMAINING_SECONDS,
  buildCreateRoomIx,
  buildJoinRoomIx,
  createKeypairSigner,
  ensureSession,
  fetchConfig,
  fetchRoom,
  loadSession,
  sendAndConfirm,
  type GameSession,
  type SessionStorage,
} from "sdk";
import { GAME_CONFIG } from "shared";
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
  /** Seats in the room, default 6. The guest pays the delegation of every seat. */
  maxPlayers?: number;
  /** Seat the guest takes. Bots fill the others. */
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
      maxPlayers: options.maxPlayers ?? GAME_CONFIG.session.maxPlayers,
      fillWithBots: true,
      msPerSlot: options.msPerSlot ?? DEVNET_ER_MS_PER_SLOT,
    });
    const room = create.keys[2]!.pubkey;
    const join = buildJoinRoomIx({
      authority: burner.publicKey,
      room,
      baseIdx: options.baseIdx ?? 0,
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
    const required = requiredGuestLamports(
      options.maxPlayers ?? GAME_CONFIG.session.maxPlayers,
      hasSession,
    );
    await ensureFunded(burner.publicKey, required, options);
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

  report("room");
  let opened: { roomId: bigint; room: PublicKey };
  try {
    opened = await createGuestRoom(burner, options);
  } catch (err) {
    if (err instanceof GuestOnboardingError) throw err;
    throw new GuestOnboardingError("room", "Could not open a room", err);
  }

  report("done");
  return { burner, session, ...opened };
}
