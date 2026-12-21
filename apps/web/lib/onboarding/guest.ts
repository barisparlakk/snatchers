import {
  ConnectionManager,
  buildCreateRoomIx,
  buildJoinRoomIx,
  createKeypairSigner,
  ensureSession,
  fetchConfig,
  sendAndConfirm,
  type GameSession,
  type SessionStorage,
} from "sdk";
import { GAME_CONFIG } from "shared";
import { Keypair, LAMPORTS_PER_SOL, type PublicKey } from "@solana/web3.js";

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
/** Enough for session top-up, room and player rent, and fees. */
export const MIN_GUEST_LAMPORTS = Math.round(0.05 * LAMPORTS_PER_SOL);
/** Devnet ER slot duration (S-SP1); a room stores it to convert durations into slots. */
export const DEVNET_ER_MS_PER_SLOT = 10;

export interface GuestOnboardingOptions {
  connections: ConnectionManager;
  /** Faucet service base URL, e.g. `process.env.NEXT_PUBLIC_FAUCET_URL`. */
  faucetUrl: string;
  onProgress?: (progress: GuestProgress) => void;
  storage?: SessionStorage;
  fetchImpl?: typeof fetch;
  msPerSlot?: number;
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

async function ensureFunded(burner: PublicKey, options: GuestOnboardingOptions): Promise<void> {
  const balance = () => options.connections.withL1Fallback((conn) => conn.getBalance(burner));
  if ((await balance()) >= MIN_GUEST_LAMPORTS) return;

  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${options.faucetUrl.replace(/\/$/, "")}/faucet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pubkey: burner.toBase58() }),
  });
  if (!response.ok) {
    let reason = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) reason = body.error;
    } catch {
      // Keep the status code.
    }
    throw new GuestOnboardingError("funding", `Faucet refused the request: ${reason}`);
  }

  const deadline = Date.now() + (options.fundingTimeoutMs ?? 20_000);
  while (Date.now() < deadline) {
    if ((await balance()) >= MIN_GUEST_LAMPORTS) return;
    await sleep(options.pollIntervalMs ?? 500);
  }
  throw new GuestOnboardingError("funding", "Devnet SOL did not arrive in time");
}

/**
 * Creates a bot-filled room and joins it in one transaction signed by the burner. The room id
 * comes from Config, so a concurrent creator can take it first; retry with a fresh id then.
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
    }
  }
  throw new GuestOnboardingError("room", "Could not open a room", lastError);
}

/**
 * Guest flow: burner key, devnet SOL from the faucet, a session key and a bot room. Everything is
 * signed by the burner in the page, so the player never sees a wallet prompt. Navigate to
 * `/play/${roomId}` with the result.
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
    await ensureFunded(burner.publicKey, options);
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
    });
  } catch (err) {
    throw new GuestOnboardingError("session", "Could not open a game session", err);
  }

  report("room");
  const { roomId, room } = await createGuestRoom(burner, options);

  report("done");
  return { burner, session, roomId, room };
}
