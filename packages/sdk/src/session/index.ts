import { Buffer } from "buffer";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type Commitment,
  type Connection,
} from "@solana/web3.js";
import { SNATCHERS_PROGRAM_ID } from "../constants.js";
import type { ConnectionManager } from "../connections.js";
import { sendAndConfirm } from "../sender.js";
import { createKeypairSigner, type TransactionSigner } from "../signer.js";

/** MagicBlock session keys program (`gpl_session`, crate `session-keys` 3.1.1). */
export const SESSION_KEYS_PROGRAM_ID = new PublicKey("KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5");
export const SESSION_TOKEN_V2_SEED = "session_token_v2";
/** The session program rejects tokens valid for longer than a week. */
export const MAX_SESSION_VALIDITY_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_SESSION_VALIDITY_SECONDS = 4 * 60 * 60;
/** Lamports moved to the session signer so it can pay ER and L1 fees. */
export const DEFAULT_SESSION_TOP_UP_LAMPORTS = 10_000_000;
/** Treat a session as expired this long before `valid_until` to avoid racing the chain clock. */
export const SESSION_EXPIRY_MARGIN_SECONDS = 60;

// Anchor discriminators: sha256("global:<ix>")[..8] and sha256("account:SessionTokenV2Account")[..8].
const CREATE_SESSION_V2_DISCRIMINATOR = Uint8Array.from([223, 233, 108, 7, 65, 194, 235, 38]);
const REVOKE_SESSION_V2_DISCRIMINATOR = Uint8Array.from([211, 59, 125, 188, 43, 155, 8, 102]);
const SESSION_TOKEN_V2_DISCRIMINATOR = Uint8Array.from([178, 3, 85, 254, 13, 116, 128, 41]);
const SESSION_TOKEN_V2_LEN = 8 + 32 * 4 + 8;

export interface SessionTokenV2Account {
  authority: PublicKey;
  targetProgram: PublicKey;
  sessionSigner: PublicKey;
  feePayer: PublicKey;
  validUntil: number;
}

/** PDA of the session token for `(target program, session signer, authority)`. */
export function findSessionTokenPda(
  sessionSigner: PublicKey,
  authority: PublicKey,
  targetProgram: PublicKey = SNATCHERS_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from(SESSION_TOKEN_V2_SEED),
      targetProgram.toBuffer(),
      sessionSigner.toBuffer(),
      authority.toBuffer(),
    ],
    SESSION_KEYS_PROGRAM_ID,
  );
}

function encodeOption(value: Buffer | null): Buffer {
  return value === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), value]);
}

function i64(value: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigInt64LE(BigInt(value));
  return out;
}

function u64(value: number | bigint): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
}

export interface CreateSessionIxParams {
  sessionSigner: PublicKey;
  authority: PublicKey;
  /** Pays the token rent and the top-up. Defaults to `authority`. */
  feePayer?: PublicKey;
  targetProgram?: PublicKey;
  /** Unix seconds. */
  validUntil: number;
  /** Lamports to move to the session signer; omit or 0 for none. */
  topUpLamports?: number;
}

/** `create_session_v2(top_up, valid_until, lamports)`. Signers: session signer, fee payer, authority. */
export function buildCreateSessionV2Ix(params: CreateSessionIxParams): TransactionInstruction {
  const targetProgram = params.targetProgram ?? SNATCHERS_PROGRAM_ID;
  const feePayer = params.feePayer ?? params.authority;
  const [sessionToken] = findSessionTokenPda(params.sessionSigner, params.authority, targetProgram);
  const topUp = (params.topUpLamports ?? 0) > 0;
  const data = Buffer.concat([
    Buffer.from(CREATE_SESSION_V2_DISCRIMINATOR),
    encodeOption(Buffer.from([topUp ? 1 : 0])),
    encodeOption(i64(params.validUntil)),
    encodeOption(topUp ? u64(params.topUpLamports!) : null),
  ]);
  return new TransactionInstruction({
    programId: SESSION_KEYS_PROGRAM_ID,
    keys: [
      { pubkey: sessionToken, isSigner: false, isWritable: true },
      { pubkey: params.sessionSigner, isSigner: true, isWritable: true },
      { pubkey: feePayer, isSigner: true, isWritable: true },
      { pubkey: params.authority, isSigner: true, isWritable: false },
      { pubkey: targetProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/** `revoke_session_v2()`. The authority must sign while the session is still valid. */
export function buildRevokeSessionV2Ix(params: {
  sessionToken: PublicKey;
  authority: PublicKey;
  feePayer?: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: SESSION_KEYS_PROGRAM_ID,
    keys: [
      { pubkey: params.sessionToken, isSigner: false, isWritable: true },
      { pubkey: params.feePayer ?? params.authority, isSigner: false, isWritable: true },
      { pubkey: params.authority, isSigner: true, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(REVOKE_SESSION_V2_DISCRIMINATOR),
  });
}

export function decodeSessionTokenV2(data: Uint8Array): SessionTokenV2Account {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (
    buf.length < SESSION_TOKEN_V2_LEN ||
    !buf.subarray(0, 8).equals(Buffer.from(SESSION_TOKEN_V2_DISCRIMINATOR))
  ) {
    throw new Error("Account is not a SessionTokenV2Account");
  }
  const key = (offset: number) => new PublicKey(buf.subarray(offset, offset + 32));
  return {
    authority: key(8),
    targetProgram: key(40),
    sessionSigner: key(72),
    feePayer: key(104),
    validUntil: Number(buf.readBigInt64LE(136)),
  };
}

export async function fetchSessionToken(
  connection: Connection,
  sessionToken: PublicKey,
  commitment?: Commitment,
): Promise<SessionTokenV2Account | null> {
  const info = await connection.getAccountInfo(sessionToken, commitment);
  if (!info || !info.owner.equals(SESSION_KEYS_PROGRAM_ID)) return null;
  return decodeSessionTokenV2(info.data);
}

/** A live session: sign gameplay instructions with `signer` and pass `sessionToken` and `authority`. */
export interface GameSession {
  keypair: Keypair;
  signer: TransactionSigner;
  authority: PublicKey;
  sessionToken: PublicKey;
  validUntil: number;
}

export function isSessionExpired(
  session: Pick<GameSession, "validUntil">,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  return nowSeconds >= session.validUntil - SESSION_EXPIRY_MARGIN_SECONDS;
}

/** Minimal storage interface, satisfied by `window.localStorage`. */
export interface SessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredSession {
  secretKey: number[];
  authority: string;
  sessionToken: string;
  validUntil: number;
}

export function sessionStorageKey(
  authority: PublicKey,
  targetProgram: PublicKey = SNATCHERS_PROGRAM_ID,
): string {
  return `snatchers:session:${targetProgram.toBase58()}:${authority.toBase58()}`;
}

function defaultStorage(): SessionStorage | undefined {
  try {
    const candidate = (globalThis as { localStorage?: SessionStorage }).localStorage;
    return candidate ?? undefined;
  } catch {
    // Storage can throw in private browsing or sandboxed frames.
    return undefined;
  }
}

/** Persists a session. Storage failures are swallowed: the session still works for this page. */
export function saveSession(
  session: GameSession,
  storage: SessionStorage | undefined = defaultStorage(),
  targetProgram: PublicKey = SNATCHERS_PROGRAM_ID,
): boolean {
  if (!storage) return false;
  const stored: StoredSession = {
    secretKey: Array.from(session.keypair.secretKey),
    authority: session.authority.toBase58(),
    sessionToken: session.sessionToken.toBase58(),
    validUntil: session.validUntil,
  };
  try {
    storage.setItem(sessionStorageKey(session.authority, targetProgram), JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

/** Loads a stored, unexpired session for `authority`, or `null`. Expired or corrupt entries are removed. */
export function loadSession(
  authority: PublicKey,
  storage: SessionStorage | undefined = defaultStorage(),
  targetProgram: PublicKey = SNATCHERS_PROGRAM_ID,
  nowSeconds?: number,
): GameSession | null {
  if (!storage) return null;
  const key = sessionStorageKey(authority, targetProgram);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const stored = JSON.parse(raw) as StoredSession;
    const keypair = Keypair.fromSecretKey(Uint8Array.from(stored.secretKey));
    const session: GameSession = {
      keypair,
      signer: createKeypairSigner(keypair),
      authority: new PublicKey(stored.authority),
      sessionToken: new PublicKey(stored.sessionToken),
      validUntil: stored.validUntil,
    };
    const [expectedToken] = findSessionTokenPda(keypair.publicKey, authority, targetProgram);
    if (
      !session.authority.equals(authority) ||
      !session.sessionToken.equals(expectedToken) ||
      isSessionExpired(session, nowSeconds)
    ) {
      storage.removeItem(key);
      return null;
    }
    return session;
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage failures.
    }
    return null;
  }
}

export function clearSession(
  authority: PublicKey,
  storage: SessionStorage | undefined = defaultStorage(),
  targetProgram: PublicKey = SNATCHERS_PROGRAM_ID,
): void {
  try {
    storage?.removeItem(sessionStorageKey(authority, targetProgram));
  } catch {
    // Ignore storage failures.
  }
}

export interface CreateSessionParams {
  connections: ConnectionManager;
  /** The player authority: a connected wallet (one approval) or a burner keypair signer. */
  authority: TransactionSigner;
  validitySeconds?: number;
  topUpLamports?: number;
  targetProgram?: PublicKey;
  storage?: SessionStorage;
  /** Reuse a stored unexpired session that still exists on L1 instead of creating one. */
  reuseExisting?: boolean;
}

/**
 * Creates a session key on L1 with one signature from the authority, stores it, and returns a
 * signer for gameplay instructions. A burner authority signs locally, so guests see no wallet
 * prompt.
 */
export async function createSession(params: CreateSessionParams): Promise<GameSession> {
  const targetProgram = params.targetProgram ?? SNATCHERS_PROGRAM_ID;
  const authority = params.authority.publicKey;
  const storage = params.storage ?? defaultStorage();

  if (params.reuseExisting !== false) {
    const stored = loadSession(authority, storage, targetProgram);
    if (stored) {
      const onchain = await params.connections.withL1Fallback((conn) =>
        fetchSessionToken(conn, stored.sessionToken),
      );
      if (onchain && onchain.sessionSigner.equals(stored.keypair.publicKey)) return stored;
      clearSession(authority, storage, targetProgram);
    }
  }

  const validity = Math.min(
    params.validitySeconds ?? DEFAULT_SESSION_VALIDITY_SECONDS,
    MAX_SESSION_VALIDITY_SECONDS,
  );
  const validUntil = Math.floor(Date.now() / 1000) + validity;
  const keypair = Keypair.generate();
  const [sessionToken] = findSessionTokenPda(keypair.publicKey, authority, targetProgram);
  const ix = buildCreateSessionV2Ix({
    sessionSigner: keypair.publicKey,
    authority,
    targetProgram,
    validUntil,
    topUpLamports: params.topUpLamports ?? DEFAULT_SESSION_TOP_UP_LAMPORTS,
  });
  await sendAndConfirm({
    connections: params.connections,
    layer: "l1",
    signer: params.authority,
    instructions: ix,
    additionalSigners: [keypair],
  });

  const session: GameSession = {
    keypair,
    signer: createKeypairSigner(keypair),
    authority,
    sessionToken,
    validUntil,
  };
  saveSession(session, storage, targetProgram);
  return session;
}

/** Returns a stored valid session, or creates a new one when it is missing or expired. */
export async function ensureSession(params: CreateSessionParams): Promise<GameSession> {
  return createSession({ ...params, reuseExisting: true });
}

/** Revokes the session on L1, returning its rent to the fee payer, and clears local storage. */
export async function revokeSession(params: {
  connections: ConnectionManager;
  authority: TransactionSigner;
  session: GameSession;
  storage?: SessionStorage;
  targetProgram?: PublicKey;
}): Promise<string> {
  const signature = await sendAndConfirm({
    connections: params.connections,
    layer: "l1",
    signer: params.authority,
    instructions: buildRevokeSessionV2Ix({
      sessionToken: params.session.sessionToken,
      authority: params.authority.publicKey,
    }),
  });
  clearSession(
    params.authority.publicKey,
    params.storage ?? defaultStorage(),
    params.targetProgram,
  );
  return signature;
}
