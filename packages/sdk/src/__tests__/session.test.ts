import { Buffer } from "buffer";
import { Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
  ConnectionManager,
  SESSION_KEYS_PROGRAM_ID,
  SNATCHERS_PROGRAM_ID,
  buildCreateSessionV2Ix,
  createKeypairSigner,
  createSession,
  ensureSession,
  decodeSessionTokenV2,
  findSessionTokenPda,
  loadSession,
  revokeSession,
  saveSession,
  sessionStorageKey,
  sweepRetiredSessions,
  type GameSession,
  type SessionStorage,
} from "../index.js";

class MemoryStorage implements SessionStorage {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

const now = () => Math.floor(Date.now() / 1000);

/** An L1 stub that tracks balances and accepts every transaction. */
function fakeL1(balances = new Map<string, number>(), tokenOwner?: () => GameSession | undefined) {
  const sent: Transaction[] = [];
  const conn = {
    getLatestBlockhash: vi.fn(async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 10,
    })),
    sendRawTransaction: vi.fn(async (raw: Buffer) => {
      sent.push(Transaction.from(raw));
      return "sig";
    }),
    confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
    getBalance: vi.fn(async (key: PublicKey) => balances.get(key.toBase58()) ?? 0),
    getAccountInfo: vi.fn(async () => {
      const session = tokenOwner?.();
      if (!session) return null;
      const validUntil = Buffer.alloc(8);
      validUntil.writeBigInt64LE(BigInt(session.validUntil));
      return {
        owner: SESSION_KEYS_PROGRAM_ID,
        data: Buffer.concat([
          Buffer.from([178, 3, 85, 254, 13, 116, 128, 41]),
          session.authority.toBuffer(),
          SNATCHERS_PROGRAM_ID.toBuffer(),
          session.keypair.publicKey.toBuffer(),
          session.authority.toBuffer(),
          validUntil,
        ]),
      };
    }),
  };
  const connections = new ConnectionManager({
    createConnection: () => conn as unknown as Connection,
  });
  return { conn, connections, sent };
}

function makeSession(authority: PublicKey, secondsLeft: number): GameSession {
  const keypair = Keypair.generate();
  return {
    keypair,
    signer: createKeypairSigner(keypair),
    authority,
    sessionToken: findSessionTokenPda(keypair.publicKey, authority)[0],
    validUntil: now() + secondsLeft,
  };
}

/** `[from, to, lamports]` when `tx` is a single system transfer. */
function transferOf(tx: Transaction): [string, string, number] {
  const ix = tx.instructions[0]!;
  expect(ix.programId.toBase58()).toBe("11111111111111111111111111111111");
  return [
    ix.keys[0]!.pubkey.toBase58(),
    ix.keys[1]!.pubkey.toBase58(),
    Number(ix.data.readBigUInt64LE(4)),
  ];
}

describe("session lifetime and top-ups", () => {
  it("reuses a session only when it outlasts a full round", async () => {
    const authorityKp = Keypair.generate();
    const authority = createKeypairSigner(authorityKp);
    const storage = new MemoryStorage();
    let stored = makeSession(authorityKp.publicKey, 3600);
    const { connections, sent } = fakeL1(new Map(), () => stored);

    saveSession(stored, storage);
    const reused = await ensureSession({ connections, authority, storage });
    expect(reused.keypair.publicKey.equals(stored.keypair.publicKey)).toBe(true);
    expect(sent).toHaveLength(0);

    // 200 s left: not expired, but a 300 s round would outlive it.
    stored = makeSession(authorityKp.publicKey, 200);
    saveSession(stored, storage);
    const replaced = await ensureSession({ connections, authority, storage });
    expect(replaced.keypair.publicKey.equals(stored.keypair.publicKey)).toBe(false);

    stored = makeSession(authorityKp.publicKey, 200);
    saveSession(stored, storage);
    const short = await ensureSession({ connections, authority, storage, minRemainingSeconds: 90 });
    expect(short.keypair.publicKey.equals(stored.keypair.publicKey)).toBe(true);
  });

  it("returns the lamports of an expired session to the authority", async () => {
    const authorityKp = Keypair.generate();
    const authority = createKeypairSigner(authorityKp);
    const storage = new MemoryStorage();
    const old = makeSession(authorityKp.publicKey, -10);
    const { connections, sent } = fakeL1(new Map([[old.keypair.publicKey.toBase58(), 9_000_000]]));
    saveSession(old, storage);

    await ensureSession({ connections, authority, storage });

    expect(sent).toHaveLength(2);
    expect(transferOf(sent[0]!)).toEqual([
      old.keypair.publicKey.toBase58(),
      authorityKp.publicKey.toBase58(),
      8_995_000,
    ]);
    expect([...storage.map.keys()]).toEqual([sessionStorageKey(authorityKp.publicKey)]);
  });

  it("doesn't sweep a replaced session while another tab may still use it", async () => {
    const authority = Keypair.generate().publicKey;
    const storage = new MemoryStorage();
    const first = makeSession(authority, 3600);
    const { connections, sent } = fakeL1(new Map([[first.keypair.publicKey.toBase58(), 50_000]]));
    saveSession(first, storage);
    saveSession(makeSession(authority, 7200), storage);

    expect(await sweepRetiredSessions({ connections, authority, storage })).toBe(0);
    expect(sent).toHaveLength(0);
    const later = now() + 3601;
    expect(await sweepRetiredSessions({ connections, authority, storage, nowSeconds: later })).toBe(
      45_000,
    );
  });

  it("keeps the key when the sweep fails, and still opens a session", async () => {
    const authorityKp = Keypair.generate();
    const storage = new MemoryStorage();
    const old = makeSession(authorityKp.publicKey, -10);
    const { conn, connections } = fakeL1(new Map([[old.keypair.publicKey.toBase58(), 9_000_000]]));
    conn.getBalance.mockRejectedValue(new Error("rpc down"));
    saveSession(old, storage);
    await ensureSession({ connections, authority: createKeypairSigner(authorityKp), storage });
    conn.getBalance.mockResolvedValue(9_000_000);
    expect(
      await sweepRetiredSessions({ connections, authority: authorityKp.publicKey, storage }),
    ).toBe(8_995_000);
  });

  it("revokes a session and returns what its key still holds", async () => {
    const authorityKp = Keypair.generate();
    const storage = new MemoryStorage();
    const session = makeSession(authorityKp.publicKey, 3600);
    const { connections, sent } = fakeL1(
      new Map([[session.keypair.publicKey.toBase58(), 1_000_000]]),
    );
    saveSession(session, storage);
    await revokeSession({
      connections,
      authority: createKeypairSigner(authorityKp),
      session,
      storage,
    });
    expect(sent).toHaveLength(2);
    expect(transferOf(sent[1]!)[2]).toBe(995_000);
    expect(storage.map.size).toBe(0);
  });
});

describe("session keys", () => {
  it("derives the session token PDA from the session program seeds", () => {
    const signer = Keypair.generate().publicKey;
    const authority = Keypair.generate().publicKey;
    const [pda] = findSessionTokenPda(signer, authority);
    const [expected] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("session_token_v2"),
        SNATCHERS_PROGRAM_ID.toBuffer(),
        signer.toBuffer(),
        authority.toBuffer(),
      ],
      SESSION_KEYS_PROGRAM_ID,
    );
    expect(pda.equals(expected)).toBe(true);
  });

  it("encodes create_session_v2 with options and the account order the program expects", () => {
    const signer = Keypair.generate().publicKey;
    const authority = Keypair.generate().publicKey;
    const ix = buildCreateSessionV2Ix({
      sessionSigner: signer,
      authority,
      validUntil: 1_700_000_000,
      topUpLamports: 5,
    });
    expect([...ix.data.subarray(0, 8)]).toEqual([223, 233, 108, 7, 65, 194, 235, 38]);
    // Some(true), Some(i64), Some(u64)
    expect(ix.data[8]).toBe(1);
    expect(ix.data[9]).toBe(1);
    expect(ix.data[10]).toBe(1);
    expect(ix.data.readBigInt64LE(11)).toBe(1_700_000_000n);
    expect(ix.data[19]).toBe(1);
    expect(ix.data.readBigUInt64LE(20)).toBe(5n);
    expect(ix.keys.map((k) => [k.isSigner, k.isWritable])).toEqual([
      [false, true],
      [true, true],
      [true, true],
      [true, false],
      [false, false],
      [false, false],
    ]);
    const none = buildCreateSessionV2Ix({ sessionSigner: signer, authority, validUntil: 1 });
    expect([...none.data.subarray(8)]).toEqual([1, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("decodes a SessionTokenV2 account", () => {
    const keys = [0, 1, 2, 3].map(() => Keypair.generate().publicKey);
    const valid = Buffer.alloc(8);
    valid.writeBigInt64LE(123n);
    const data = Buffer.concat([
      Buffer.from([178, 3, 85, 254, 13, 116, 128, 41]),
      ...keys.map((k) => k.toBuffer()),
      valid,
    ]);
    const token = decodeSessionTokenV2(data);
    expect(token.sessionSigner.equals(keys[2]!)).toBe(true);
    expect(token.validUntil).toBe(123);
    expect(() => decodeSessionTokenV2(Buffer.alloc(data.length))).toThrow();
  });

  it("stores sessions and drops expired, mismatched or corrupt entries", () => {
    const storage = new MemoryStorage();
    const authority = Keypair.generate().publicKey;
    const keypair = Keypair.generate();
    const session: GameSession = {
      keypair,
      signer: createKeypairSigner(keypair),
      authority,
      sessionToken: findSessionTokenPda(keypair.publicKey, authority)[0],
      validUntil: now() + 3600,
    };
    expect(saveSession(session, storage)).toBe(true);
    expect(loadSession(authority, storage)?.keypair.publicKey.equals(keypair.publicKey)).toBe(true);
    expect(loadSession(authority, storage, undefined, now() + 3600)).toBeNull();
    expect(storage.map.has(sessionStorageKey(authority))).toBe(false);
    storage.setItem(sessionStorageKey(authority), "{not json");
    expect(loadSession(authority, storage)).toBeNull();
    const throwing: SessionStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(saveSession(session, throwing)).toBe(false);
    expect(loadSession(authority, throwing)).toBeNull();
  });

  it("creates a session with one authority signature and the session key co-signing", async () => {
    const authorityKp = Keypair.generate();
    const authority = createKeypairSigner(authorityKp);
    const signSpy = vi.spyOn(authority, "signTransaction");
    const storage = new MemoryStorage();
    let sent: Transaction | undefined;
    const conn = {
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 10,
      })),
      sendRawTransaction: vi.fn(async (raw: Buffer) => {
        sent = Transaction.from(raw);
        return "sig";
      }),
      confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
      getAccountInfo: vi.fn(async () => null),
    } as unknown as Connection;
    const connections = new ConnectionManager({ createConnection: () => conn });
    const session = await createSession({ connections, authority, storage });
    expect(signSpy).toHaveBeenCalledTimes(1);
    expect(sent?.verifySignatures()).toBe(true);
    const signers = sent!.signatures.map((s) => s.publicKey.toBase58());
    expect(signers).toContain(authorityKp.publicKey.toBase58());
    expect(signers).toContain(session.keypair.publicKey.toBase58());
    expect(
      loadSession(authorityKp.publicKey, storage)?.sessionToken.equals(session.sessionToken),
    ).toBe(true);
  });
});
