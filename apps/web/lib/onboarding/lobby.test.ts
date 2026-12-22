import { Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import {
  ConnectionManager,
  SNATCHERS_PROGRAM_ID,
  buildDelegateBaseIx,
  buildDelegatePlayerIx,
  buildDelegateRoomIx,
  buildScheduleCrankIx,
  buildStartRoundIx,
  decodeRoom,
  encodeRoom,
  SNATCHERS_IDL,
  type RoomAccount,
} from "sdk";
import { describe, expect, it, vi } from "vitest";
import { runGuestLobby, type GuestLobbyStep } from "./lobby";

const ROOM_ID = 7n;
const ROOM_DISCRIMINATOR = SNATCHERS_IDL.accounts!.find((a) => a.name === "Room")!.discriminator;

function makeRoom(creator: PublicKey, seats: number): RoomAccount {
  // An all-zero account decodes to an empty lobby.
  const data = Buffer.alloc(2_000);
  Buffer.from(ROOM_DISCRIMINATOR).copy(data);
  return {
    ...decodeRoom(data),
    creator,
    maxPlayers: 6,
    players: Array.from({ length: 6 }, (_, i) => {
      if (i >= seats) return PublicKey.default;
      return i === 0 ? creator : Keypair.generate().publicKey;
    }),
  };
}

/** Applies the lobby instructions to an in-memory room, like the program does. */
function fakeChain(room: RoomAccount) {
  const target = { creator: room.creator, room: ROOM_ID };
  const name = (data: Uint8Array) => Buffer.from(data.subarray(0, 8)).toString("hex");
  const names = new Map([
    [name(buildDelegatePlayerIx({ ...target, baseIdx: 0, player: room.creator }).data), "player"],
    [name(buildDelegateBaseIx({ ...target, baseIdx: 0 }).data), "base"],
    [name(buildDelegateRoomIx(target).data), "room"],
    [name(buildStartRoundIx(target).data), "start"],
    [name(buildScheduleCrankIx(target).data), "crank"],
  ]);
  const sent: string[][] = [];
  const conn = {
    getAccountInfo: vi.fn(async () => ({
      owner: SNATCHERS_PROGRAM_ID,
      data: await encodeRoom(room),
    })),
    getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) =>
      keys.map(() => ({ owner: SNATCHERS_PROGRAM_ID })),
    ),
    getLatestBlockhash: vi.fn(async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 10,
    })),
    sendRawTransaction: vi.fn(async (raw: Buffer) => {
      sent.push(
        Transaction.from(raw).instructions.map((ix) => {
          const kind = names.get(name(ix.data))!;
          if (kind === "player") room.delegatedPlayers |= 1 << ix.data[8]!;
          if (kind === "base") room.delegatedBases |= 1 << ix.data[8]!;
          if (kind === "room") room.delegationComplete = true;
          if (kind === "start") room.state = { running: {} } as RoomAccount["state"];
          if (kind === "crank") room.crankScheduled = true;
          return kind === "player" || kind === "base" ? `${kind}${ix.data[8]}` : kind;
        }),
      );
      return "sig";
    }),
    confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
  };
  const connections = new ConnectionManager({
    createConnection: () => conn as unknown as Connection,
  });
  return { connections, sent, conn };
}

describe("runGuestLobby", () => {
  it("delegates a full room in three transactions, then starts it and schedules the crank", async () => {
    const burner = Keypair.generate();
    const { connections, sent } = fakeChain(makeRoom(burner.publicKey, 6));
    const steps: GuestLobbyStep[] = [];
    const live = await runGuestLobby({
      connections,
      burner,
      roomId: ROOM_ID,
      onProgress: (p) => steps.push(p.step),
    });
    expect(sent).toEqual([
      ["player0", "base0", "player1", "base1"],
      ["player2", "base2", "player3", "base3"],
      ["player4", "base4", "player5", "base5", "room"],
      ["start"],
      ["crank"],
    ]);
    expect(steps).toEqual(["waiting", "delegating", "starting", "running"]);
    expect(live.crankScheduled).toBe(true);
  });

  it("continues a lobby that a reload interrupted", async () => {
    const burner = Keypair.generate();
    const room = makeRoom(burner.publicKey, 4);
    room.delegatedPlayers = 0b0111;
    room.delegatedBases = 0b0011;
    const { connections, sent } = fakeChain(room);
    await runGuestLobby({ connections, burner, roomId: ROOM_ID });
    expect(sent).toEqual([["base2", "player3", "base3", "room"], ["start"], ["crank"]]);

    sent.length = 0;
    await runGuestLobby({ connections, burner, roomId: ROOM_ID });
    expect(sent).toEqual([]);
  });

  it("starts short after the wait, and gives up below four seats", async () => {
    const burner = Keypair.generate();
    const short = fakeChain(makeRoom(burner.publicKey, 4));
    await runGuestLobby({
      connections: short.connections,
      burner,
      roomId: ROOM_ID,
      startShortAfterMs: 0,
    });
    expect(short.sent).toHaveLength(4);

    const empty = fakeChain(makeRoom(burner.publicKey, 3));
    await expect(
      runGuestLobby({
        connections: empty.connections,
        burner,
        roomId: ROOM_ID,
        waitTimeoutMs: 0,
      }),
    ).rejects.toMatchObject({ step: "waiting", message: "Only 3 of 4 required seats filled" });
    expect(empty.sent).toHaveLength(0);
  });

  it("waits for friends as long as the guest wants, then starts with who is there", async () => {
    const burner = Keypair.generate();
    const room = makeRoom(burner.publicKey, 2);
    const { connections, sent } = fakeChain(room);
    let held = true;
    let polls = 0;
    await runGuestLobby({
      connections,
      burner,
      roomId: ROOM_ID,
      startShortAfterMs: 0,
      waitTimeoutMs: 0,
      pollIntervalMs: 1,
      isHeld: () => held,
      onProgress: () => {
        polls += 1;
        if (polls === 3) room.players[2] = Keypair.generate().publicKey;
        if (polls === 4) room.players[3] = Keypair.generate().publicKey;
        if (polls < 8) expect(sent).toEqual([]);
        else held = false;
      },
    });
    expect(polls).toBeGreaterThanOrEqual(8);
    expect(sent.at(-1)).toEqual(["crank"]);
  });

  it("sends nothing for a round that is already over", async () => {
    const burner = Keypair.generate();
    const room = makeRoom(burner.publicKey, 4);
    room.delegatedPlayers = room.delegatedBases = 0b1111;
    room.state = { ended: {} } as RoomAccount["state"];
    const { connections, sent } = fakeChain(room);
    await expect(runGuestLobby({ connections, burner, roomId: ROOM_ID })).rejects.toMatchObject({
      message: "This round is already over",
    });
    expect(sent).toEqual([]);
  });

  it("refuses a burner that didn't create the room", async () => {
    const { connections, sent } = fakeChain(makeRoom(Keypair.generate().publicKey, 6));
    await expect(
      runGuestLobby({ connections, burner: Keypair.generate(), roomId: ROOM_ID }),
    ).rejects.toMatchObject({ message: "Only the room creator can start this room" });
    expect(sent).toHaveLength(0);
  });
});
