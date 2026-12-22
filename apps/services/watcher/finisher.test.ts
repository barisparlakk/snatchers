import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConnectionManager,
  DELEGATION_PROGRAM_ID,
  SNATCHERS_IDL,
  SNATCHERS_PROGRAM_ID,
  decodeRoom,
  encodeRoom,
  findBasePda,
  findPlayerPda,
  findRoomPda,
  getRoomStateName,
  type RoomAccount,
  type RoomStateName,
} from "sdk";
import { testCreature, testSnapshot } from "sdk/testing";
import { toSdkPublicKey, type SdkPublicKey } from "./config.js";
import {
  MIN_FINISHER_LAMPORTS,
  RoundFinisher,
  loadFinisherSigner,
  type RoundFinisherOptions,
  type UnfinishedRound,
} from "./finisher.js";
import { WatcherMetrics } from "./health.js";

type SdkBN = ReturnType<typeof testCreature>["id"];
const BN = testCreature(0).id.constructor as new (value: number) => SdkBN;

const SEATS = 2;
const END_SLOT = 10_000;
const MS_PER_SLOT = 10;
const GRACE_MS = 90_000;
/** The first slot in which the finisher may act. */
const DUE_SLOT = END_SLOT + GRACE_MS / MS_PER_SLOT;

type Step = "end_round" | "settle_round" | "finalize_room";
type Layer = "l1" | "er";

const discriminators = (["end_round", "settle_round", "finalize_room"] as const).map((step) => {
  const camel = step.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
  const found = SNATCHERS_IDL.instructions.find(({ name }) => name === step || name === camel)!;
  return { step, bytes: Buffer.from(found.discriminator) };
});

/** L1 and the ER with the parts of the program that finishing a round needs. */
class FakeChain {
  erSlot = DUE_SLOT;
  lamports = 1_000_000_000;
  readonly sent: { step: Step; roomId: number }[] = [];
  /** Runs before a transaction executes. Throw to refuse it. */
  beforeStep: (step: Step, roomId: number) => Promise<void> | void = () => undefined;
  /** Never answers RPC calls once true. */
  hangs = false;

  private readonly accounts: Record<Layer, Map<string, { data: Buffer; owner: SdkPublicKey }>> = {
    l1: new Map(),
    er: new Map(),
  };
  private readonly roomIds = new Map<string, number>();
  private signatures = 0;

  async addRoom(roomId: number, state: RoomStateName): Promise<UnfinishedRound> {
    const [address] = findRoomPda(roomId);
    const authorities = [1, 2].map((byte) =>
      toSdkPublicKey(new Uint8Array(32).fill(roomId * 10 + byte)),
    );
    const empty = toSdkPublicKey(new Uint8Array(32));
    const { room } = testSnapshot({
      seats: SEATS,
      room: {
        id: new BN(roomId),
        state: { [state]: {} } as unknown as RoomAccount["state"],
        maxPlayers: SEATS,
        players: Array.from({ length: 6 }, (_, seat) => authorities[seat] ?? empty),
        creator: authorities[0]!,
        endSlot: new BN(END_SLOT),
        msPerSlot: MS_PER_SLOT,
        delegationComplete: true,
        delegatedPlayers: 0b11,
        delegatedBases: 0b11,
      },
    });
    await this.setRoom(room!);
    return {
      roomId: BigInt(roomId),
      roomAddress: address,
      endSlot: BigInt(END_SLOT),
      msPerSlot: MS_PER_SLOT,
    };
  }

  setUndecodable(roomId: number): void {
    const [address] = findRoomPda(roomId);
    this.accounts.er.get(address.toBase58())!.data = Buffer.alloc(40, 7);
  }

  releaseOnErOnly(roomId: number): void {
    const [address] = findRoomPda(roomId);
    this.accounts.er.get(address.toBase58())!.owner = DELEGATION_PROGRAM_ID;
  }

  stateOnL1(roomId: number): RoomStateName | "delegated" {
    const info = this.accounts.l1.get(findRoomPda(roomId)[0].toBase58())!;
    if (info.owner.equals(DELEGATION_PROGRAM_ID)) return "delegated";
    return getRoomStateName(decodeRoom(info.data).state);
  }

  /** What a page does at the bell. Skips steps that are already done. */
  async finishLikeAPage(roomId: number): Promise<void> {
    await this.apply("end_round", roomId, 0, 0);
    await this.apply("settle_round", roomId, 0b11, 0b11);
    await this.apply("settle_round", roomId, 0, 0);
    await this.apply("finalize_room", roomId, 0, 0);
  }

  steps(roomId: number): Step[] {
    return this.sent.filter((entry) => entry.roomId === roomId).map(({ step }) => step);
  }

  connect(): ConnectionManager {
    return new ConnectionManager({
      l1RpcUrl: "http://l1.test",
      erRpcUrl: "http://er.test",
      createConnection: (endpoint) =>
        this.connection(endpoint.includes("l1") ? "l1" : "er") as unknown as ConnectionManager["l1"],
    });
  }

  private connection(layer: Layer) {
    const answer = async <T>(value: () => T): Promise<T> => {
      if (this.hangs) await new Promise(() => undefined);
      return value();
    };
    const read = (address: SdkPublicKey) => this.accounts[layer].get(address.toBase58()) ?? null;
    return {
      getSlot: () => answer(() => this.erSlot),
      getBalance: () => answer(() => this.lamports),
      getAccountInfo: (address: SdkPublicKey) => answer(() => read(address)),
      getMultipleAccountsInfo: (addresses: SdkPublicKey[]) => answer(() => addresses.map(read)),
      getLatestBlockhash: () =>
        answer(() => ({
          blockhash: SNATCHERS_PROGRAM_ID.toBase58(),
          lastValidBlockHeight: 1_000,
        })),
      sendRawTransaction: async (raw: Uint8Array) => {
        await answer(() => undefined);
        await this.execute(layer, Buffer.from(raw));
        return `signature-${++this.signatures}`;
      },
      confirmTransaction: () => answer(() => ({ value: { err: null } })),
    };
  }

  private async execute(layer: Layer, raw: Buffer): Promise<void> {
    const found = discriminators.find(({ bytes }) => raw.includes(bytes))!;
    expect(layer).toBe(found.step === "finalize_room" ? "l1" : "er");
    const masks = raw.indexOf(found.bytes) + found.bytes.length;
    const roomId = [...this.roomIds].find(([address]) =>
      raw.includes(Buffer.from(toSdkPublicKey(address).toBytes())),
    )![1];
    this.sent.push({ step: found.step, roomId });
    await this.beforeStep(found.step, roomId);
    if (!(await this.apply(found.step, roomId, raw[masks] ?? 0, raw[masks + 1] ?? 0))) {
      throw new Error("custom program error: 0x178c"); // RoundNotSettling
    }
  }

  private async setRoom(room: RoomAccount): Promise<void> {
    const roomId = room.id.toNumber();
    const [address] = findRoomPda(roomId);
    this.roomIds.set(address.toBase58(), roomId);
    const data = await encodeRoom(room);
    this.accounts.er.set(address.toBase58(), { data, owner: SNATCHERS_PROGRAM_ID });
    const lobby = await encodeRoom({ ...room, state: { lobby: {} } as RoomAccount["state"] });
    this.accounts.l1.set(address.toBase58(), { data: lobby, owner: DELEGATION_PROGRAM_ID });
    for (let seat = 0; seat < SEATS; seat++) {
      for (const pda of this.seatPdas(room, seat)) {
        const account = { data: Buffer.alloc(8), owner: DELEGATION_PROGRAM_ID };
        this.accounts.l1.set(pda.toBase58(), account);
      }
    }
  }

  private seatPdas(room: RoomAccount, seat: number): [SdkPublicKey, SdkPublicKey] {
    const [address] = findRoomPda(room.id.toNumber());
    return [findPlayerPda(address, room.players[seat]!)[0], findBasePda(address, seat)[0]];
  }

  /** Returns false when the program would refuse the instruction. */
  private async apply(
    step: Step,
    roomId: number,
    playerMask: number,
    baseMask: number,
  ): Promise<boolean> {
    const key = findRoomPda(roomId)[0].toBase58();
    const l1 = this.accounts.l1.get(key)!;
    const er = this.accounts.er.get(key)!;
    if (step === "finalize_room") {
      const room = decodeRoom(l1.data);
      if (!l1.owner.equals(SNATCHERS_PROGRAM_ID) || getRoomStateName(room.state) !== "settling") {
        return false;
      }
      l1.data = await encodeRoom({ ...room, state: { ended: {} } as RoomAccount["state"] });
      return true;
    }
    const room = decodeRoom(er.data);
    if (step === "end_round") {
      er.data = await encodeRoom({ ...room, state: { settling: {} } as RoomAccount["state"] });
      return true;
    }
    if (getRoomStateName(room.state) !== "settling") return false;
    if (playerMask === 0 && baseMask === 0) {
      if (l1.owner.equals(SNATCHERS_PROGRAM_ID)) return true;
      l1.data = await encodeRoom({ ...room, delegationComplete: false });
      l1.owner = SNATCHERS_PROGRAM_ID;
      return true;
    }
    for (let seat = 0; seat < SEATS; seat++) {
      const [player, base] = this.seatPdas(room, seat);
      const returned = [
        ...(playerMask & (1 << seat) ? [player] : []),
        ...(baseMask & (1 << seat) ? [base] : []),
      ];
      for (const pda of returned) this.accounts.l1.get(pda.toBase58())!.owner = SNATCHERS_PROGRAM_ID;
    }
    return true;
  }
}

async function secretKeyJson(): Promise<string> {
  return JSON.stringify([...(await Keypair.generate()).secretKey]);
}

async function makeFinisher(
  chain: FakeChain,
  rounds: readonly UnfinishedRound[],
  overrides: Partial<RoundFinisherOptions> = {},
) {
  const entries: Record<string, unknown>[] = [];
  const push = (entry: Record<string, unknown>) => void entries.push(entry);
  const metrics = new WatcherMetrics();
  const clock = { ms: 1_700_000_000_000 };
  const finisher = new RoundFinisher({
    connections: chain.connect(),
    signer: await loadFinisherSigner(await secretKeyJson()),
    getUnfinishedRounds: () => rounds,
    programId: SNATCHERS_PROGRAM_ID,
    logger: { info: push, warn: push, error: push },
    metrics,
    graceMs: GRACE_MS,
    settlePollMs: 1,
    now: () => clock.ms,
    ...overrides,
  });
  finishers.push(finisher);
  const named = (event: string) => entries.filter((entry) => entry.event === event);
  return { finisher, entries, named, clock, counters: () => metrics.getSnapshot().counters };
}

const finishers: RoundFinisher[] = [];
afterEach(async () => {
  for (const finisher of finishers.splice(0)) await finisher.stop();
});

describe("RoundFinisher", () => {
  it("leaves a round to its pages until the grace period is over", async () => {
    const chain = new FakeChain();
    const { finisher } = await makeFinisher(chain, [await chain.addRoom(1, "running")]);

    for (const slot of [END_SLOT - 5_000, END_SLOT, DUE_SLOT - 1]) {
      chain.erSlot = slot;
      expect(await finisher.runOnce()).toBeNull();
    }
    expect(chain.sent).toEqual([]);

    chain.erSlot = DUE_SLOT;
    expect(await finisher.runOnce()).toBe(1n);
  });

  it("ends, settles and finalizes a round that still runs", async () => {
    const chain = new FakeChain();
    const { finisher, named, counters } = await makeFinisher(chain, [
      await chain.addRoom(1, "running"),
    ]);

    await finisher.runOnce();

    expect(chain.stateOnL1(1)).toBe("ended");
    // Two batches of seats, then the room.
    expect(chain.steps(1)).toEqual([
      "end_round",
      "settle_round",
      "settle_round",
      "settle_round",
      "finalize_room",
    ]);
    expect(counters()).toMatchObject({ roundsFinished: 1, finishErrors: 0 });
    expect(named("watcher_round_finished")).toMatchObject([
      { roomId: "1", endRound: expect.any(String), finalize: expect.any(String) },
    ]);
  });

  it("does not end a round that is already settling", async () => {
    const chain = new FakeChain();
    const { finisher } = await makeFinisher(chain, [await chain.addRoom(1, "settling")]);
    await finisher.runOnce();
    expect(chain.stateOnL1(1)).toBe("ended");
    expect(chain.steps(1)).not.toContain("end_round");
  });

  it("finishes one room per pass, in the given order, and never touches it again", async () => {
    const chain = new FakeChain();
    const rounds = [
      await chain.addRoom(3, "settling"),
      await chain.addRoom(2, "settling"),
      await chain.addRoom(1, "settling"),
    ];
    const { finisher, counters } = await makeFinisher(chain, rounds);

    const picked = [];
    for (let pass = 0; pass < 4; pass++) picked.push(await finisher.runOnce());

    expect(picked).toEqual([3n, 2n, 1n, null]);
    expect(counters().roundsFinished).toBe(3);
  });

  it.each<[string, Step]>([
    ["before end_round", "end_round"],
    ["before the settlement", "settle_round"],
    ["before finalize_room", "finalize_room"],
  ])("counts it as done when a page finishes the round just %s", async (_, raceAt) => {
    const chain = new FakeChain();
    const { finisher, named, counters } = await makeFinisher(chain, [
      await chain.addRoom(1, "running"),
    ]);
    let raced = false;
    chain.beforeStep = async (step, roomId) => {
      if (step !== raceAt || raced) return;
      raced = true;
      await chain.finishLikeAPage(roomId);
      throw new Error("Transaction simulation failed: somebody was faster");
    };

    await finisher.runOnce();

    expect(raced).toBe(true);
    expect(chain.stateOnL1(1)).toBe("ended");
    expect(counters()).toMatchObject({ roundsFinished: 0, finishErrors: 0 });
    expect(named("watcher_round_finished_by_others")).toHaveLength(1);
    expect(await finisher.runOnce()).toBeNull();
  });

  it("sends nothing when the round is already finished", async () => {
    const chain = new FakeChain();
    const round = await chain.addRoom(1, "running");
    await chain.finishLikeAPage(1);
    const { finisher, counters } = await makeFinisher(chain, [round]);
    await finisher.runOnce();
    expect(chain.sent).toEqual([]);
    expect(counters()).toMatchObject({ roundsFinished: 0, finishErrors: 0 });
  });

  it("retries with growing delays, then gives up until a restart", async () => {
    const chain = new FakeChain();
    const round = await chain.addRoom(1, "running");
    const { finisher, named, clock, counters } = await makeFinisher(chain, [round]);
    chain.beforeStep = () => {
      throw new Error("custom program error: 0x1787"); // InvalidRoomAccounts
    };

    for (const delayMs of [30_000, 60_000, 120_000, 240_000]) {
      expect(await finisher.runOnce()).toBe(1n);
      clock.ms += delayMs - 1;
      expect(await finisher.runOnce()).toBeNull();
      clock.ms += 1;
    }
    expect(await finisher.runOnce()).toBe(1n);
    clock.ms += 7 * 24 * 60 * 60_000;
    expect(await finisher.runOnce()).toBeNull();

    expect(chain.steps(1)).toHaveLength(5);
    expect(counters()).toMatchObject({ roundsFinished: 0, finishErrors: 5 });
    expect(named("watcher_finish_failed").map((entry) => entry.retryInMs)).toEqual([
      30_000, 60_000, 120_000, 240_000,
    ]);
    expect(named("watcher_finish_given_up")).toMatchObject([
      { roomId: "1", attempt: 5, error: expect.stringContaining("InvalidRoomAccounts") },
    ]);

    chain.beforeStep = () => undefined;
    const restarted = await makeFinisher(chain, [round]);
    await restarted.finisher.runOnce();
    expect(chain.stateOnL1(1)).toBe("ended");
  });

  it("goes on with the other rooms while one waits for its retry", async () => {
    const chain = new FakeChain();
    const rounds = [await chain.addRoom(2, "settling"), await chain.addRoom(1, "settling")];
    const { finisher } = await makeFinisher(chain, rounds);
    chain.releaseOnErOnly(2);
    expect(await finisher.runOnce()).toBe(2n);
    expect(await finisher.runOnce()).toBe(1n);
    expect(chain.stateOnL1(1)).toBe("ended");
  });

  it("picks up a settlement that failed halfway", async () => {
    const chain = new FakeChain();
    const { finisher, clock, counters } = await makeFinisher(chain, [
      await chain.addRoom(1, "running"),
    ]);
    chain.beforeStep = (step) => {
      if (step === "finalize_room") throw new Error("429 Too Many Requests");
    };
    await finisher.runOnce();
    expect(chain.stateOnL1(1)).toBe("settling");

    chain.beforeStep = () => undefined;
    chain.sent.length = 0;
    clock.ms += 30_000;
    await finisher.runOnce();
    expect(chain.steps(1)).toEqual(["finalize_room"]);
    expect(counters()).toMatchObject({ roundsFinished: 1, finishErrors: 1 });
  });

  it("skips a room with an unknown layout for good, without counting an error", async () => {
    const chain = new FakeChain();
    const { finisher, named, clock, counters } = await makeFinisher(chain, [
      await chain.addRoom(7, "running"),
    ]);
    chain.setUndecodable(7);
    await finisher.runOnce();
    clock.ms += 24 * 60 * 60_000;
    expect(await finisher.runOnce()).toBeNull();
    expect(named("watcher_finish_skipped")).toHaveLength(1);
    expect(counters().finishErrors).toBe(0);
    expect(chain.sent).toEqual([]);
  });

  it("waits for money instead of using up the attempts of every room", async () => {
    const chain = new FakeChain();
    chain.lamports = MIN_FINISHER_LAMPORTS - 1;
    const { finisher, named, counters } = await makeFinisher(chain, [
      await chain.addRoom(1, "settling"),
    ]);
    for (let pass = 0; pass < 7; pass++) expect(await finisher.runOnce()).toBeNull();
    expect(named("watcher_finisher_low_balance")).toHaveLength(1);
    expect(counters().finishErrors).toBe(0);

    chain.lamports = MIN_FINISHER_LAMPORTS;
    expect(await finisher.runOnce()).toBe(1n);
    expect(chain.stateOnL1(1)).toBe("ended");
  });

  it("stops at once in the middle of an attempt, without counting an error", async () => {
    const chain = new FakeChain();
    const { finisher, named, counters } = await makeFinisher(chain, [
      await chain.addRoom(1, "running"),
    ]);
    chain.beforeStep = () => {
      chain.hangs = true;
    };
    finisher.start();
    await vi.waitFor(() => expect(chain.hangs).toBe(true));

    const startedAt = Date.now();
    await finisher.stop();
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(counters().finishErrors).toBe(0);
    expect(named("watcher_finish_failed")).toEqual([]);
  });

  it("gives up on an RPC node that never answers and keeps running", async () => {
    const chain = new FakeChain();
    chain.hangs = true;
    const { finisher, named } = await makeFinisher(chain, [await chain.addRoom(1, "running")], {
      attemptTimeoutMs: 20,
      pollMs: 5,
    });
    finisher.start();
    await vi.waitFor(() => expect(named("watcher_finisher_pass_failed").length).toBeGreaterThan(1));
    chain.hangs = false;
    await vi.waitFor(() => expect(chain.sent.length).toBeGreaterThan(0));
  });
});

describe("loadFinisherSigner", () => {
  it("accepts a key in the faucet's format", async () => {
    const keypair = await Keypair.generate();
    const signer = await loadFinisherSigner(` ${JSON.stringify([...keypair.secretKey])}\n`);
    expect(signer.publicKey.toBase58()).toBe(keypair.publicKey.toBase58());
  });

  it("rejects anything else without repeating it", async () => {
    const good = JSON.parse(await secretKeyJson()) as number[];
    const other = JSON.parse(await secretKeyJson()) as number[];
    const bad = [
      "",
      "not json 12345",
      JSON.stringify(good.slice(0, 32)),
      JSON.stringify([...good.slice(0, 63), 256]),
      JSON.stringify([...good.slice(0, 63), "1"]),
      JSON.stringify([...good.slice(0, 32), ...other.slice(32)]),
      JSON.stringify({ secretKey: good }),
    ];
    for (const raw of bad) {
      const error = await loadFinisherSigner(raw).then(
        () => null,
        (err: Error) => err,
      );
      expect(error?.message).toMatch(/^WATCHER_FINISHER_SECRET_KEY /);
      expect(error?.message).not.toContain(good.slice(0, 4).join(","));
      expect(error?.message).not.toContain("12345");
      expect(error?.cause).toBeUndefined();
    }
  });
});
