import { BN, Program, type Provider } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  type AccountMeta,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  MPL_CORE_PROGRAM_ID,
  SNATCHERS_IDL,
  SNATCHERS_PROGRAM_ID,
  buildBuyInsuranceIx,
  buildBuyIx,
  buildCashOutIx,
  buildDepositIx,
  buildDropIx,
  buildGrabIx,
  buildLockDoorIx,
  buildPlaceIx,
  buildSellToBankIx,
  buildSetCollectionIx,
  buildTagIx,
  findBasePda,
  findCollectionAuthorityPda,
  findCollectionPda,
  findConfigPda,
  findCreatureAssetPda,
  findPlayerPda,
  findRoomPda,
  getSnatchersCoder,
  parseCreatureStolen,
  stolenFromSeat,
  type Snatchers,
} from "../index.js";

const program = new Program<Snatchers>(
  SNATCHERS_IDL as unknown as Snatchers,
  { connection: null as unknown as Connection } as Provider,
);
const [room] = findRoomPda(9);
const seated = [0, 1, 3, 4];
const players = Array.from({ length: 6 }, (_, seat) =>
  seated.includes(seat) ? Keypair.generate().publicKey : PublicKey.default,
);
const playerOf = (seat: number) => findPlayerPda(room, players[seat]!)[0];
const baseOf = (seat: number) => findBasePda(room, seat)[0];
const pairs = (...seats: number[]): AccountMeta[] =>
  seats.flatMap((seat) =>
    [playerOf(seat), baseOf(seat)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
  );
const payer = Keypair.generate().publicKey;
const sessionToken = Keypair.generate().publicKey;
const seat = { payer, room, players, baseIdx: 1 };
const own = { payer, room, player: playerOf(1), base: baseOf(1), sessionToken: null };
const magic = { magicProgram: MAGIC_PROGRAM_ID, magicContext: MAGIC_CONTEXT_ID };

const plain = (ix: TransactionInstruction) => ({
  programId: ix.programId.toBase58(),
  data: ix.data.toString("hex"),
  keys: ix.keys.map((key) => ({ ...key, pubkey: key.pubkey.toBase58() })),
});
const expectSameIx = (actual: TransactionInstruction, expected: TransactionInstruction) =>
  expect(plain(actual)).toEqual(plain(expected));

describe("Gameplay builders match Anchor Program.methods", () => {
  it("builds buy with a wallet and with a session key", async () => {
    const params = { ...seat, beltSlot: 2, expectedCreatureId: 77n };
    const method = program.methods.buy(2, new BN(77));
    expectSameIx(buildBuyIx(params), await method.accountsStrict(own).instruction());
    expectSameIx(
      buildBuyIx({ ...params, sessionToken }),
      await method.accountsStrict({ ...own, sessionToken }).instruction(),
    );
  });

  it("builds the pedestal actions, with the other seats where income is settled", async () => {
    const pedestal = { ...seat, pedestalIdx: 3 };
    expectSameIx(
      buildPlaceIx(pedestal),
      await program.methods
        .place(3)
        .accountsStrict(own)
        .remainingAccounts(pairs(0, 3, 4))
        .instruction(),
    );
    expectSameIx(
      buildSellToBankIx(pedestal),
      await program.methods
        .sellToBank(3)
        .accountsStrict(own)
        .remainingAccounts(pairs(0, 3, 4))
        .instruction(),
    );
    expectSameIx(
      buildBuyInsuranceIx(pedestal),
      await program.methods.buyInsurance(3).accountsStrict(own).instruction(),
    );
  });

  it("builds lock_door without other seats", async () => {
    const { player, ...accounts } = own;
    expectSameIx(
      buildLockDoorIx(seat),
      await program.methods
        .lockDoor()
        .accountsStrict({ ...accounts, player })
        .instruction(),
    );
  });

  it("builds grab and tag with the rival named and left out of the extra seats", async () => {
    const rival = { ...own, rivalPlayer: playerOf(4), rivalBase: baseOf(4) };
    expectSameIx(
      buildGrabIx({ ...seat, rivalIdx: 4, pedestalIdx: 0 }),
      await program.methods
        .grab(4, 0)
        .accountsStrict(rival)
        .remainingAccounts(pairs(0, 3))
        .instruction(),
    );
    expectSameIx(
      buildTagIx({ ...seat, carrierIdx: 4 }),
      await program.methods
        .tag(4)
        .accountsStrict(rival)
        .remainingAccounts(pairs(0, 3))
        .instruction(),
    );
  });

  it("builds deposit and drop for stolen and bought creatures", async () => {
    const stolen = { victimPlayer: playerOf(3), victimBase: baseOf(3) };
    const bought = { victimPlayer: null, victimBase: null };
    expectSameIx(
      buildDepositIx({ ...seat, victimIdx: 3 }),
      await program.methods
        .deposit()
        .accountsStrict({ ...own, ...stolen, ...magic })
        .remainingAccounts(pairs(0, 4))
        .instruction(),
    );
    expectSameIx(
      buildDropIx({ ...seat, victimIdx: 3 }),
      await program.methods
        .drop()
        .accountsStrict({ ...own, ...stolen })
        .remainingAccounts(pairs(0, 4))
        .instruction(),
    );
    expectSameIx(
      buildDropIx({ ...seat, victimIdx: null }),
      await program.methods
        .drop()
        .accountsStrict({ ...own, ...bought })
        .instruction(),
    );
  });

  it("refuses an empty seat", () => {
    expect(() => buildGrabIx({ ...seat, rivalIdx: 2, pedestalIdx: 0 })).toThrow("Seat 2 is empty");
    expect(() => buildLockDoorIx({ ...seat, baseIdx: 5 })).toThrow("Seat 5 is empty");
  });
});

describe("Cash-out builders match Anchor Program.methods", () => {
  const [config] = findConfigPda();
  const [collection] = findCollectionPda();
  const [collectionAuthority] = findCollectionAuthorityPda();
  const shared = {
    config,
    collection,
    collectionAuthority,
    mplCoreProgram: MPL_CORE_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };

  it("builds set_collection", async () => {
    const uri = "https://snatchers.example/collection.json";
    expectSameIx(
      buildSetCollectionIx({ admin: payer, uri }),
      await program.methods
        .setCollection(uri)
        .accountsStrict({ admin: payer, ...shared })
        .instruction(),
    );
  });

  it("builds cash_out for the owner, and with another payer and recipient", async () => {
    const owner = players[1]!;
    const recipient = Keypair.generate().publicKey;
    const accounts = {
      owner,
      room,
      base: baseOf(1),
      asset: findCreatureAssetPda(77n)[0],
      ...shared,
    };
    const params = { owner, room, baseIdx: 1, pedestalIdx: 2, creatureId: 77n };
    const method = program.methods.cashOut(2);
    const alone = await method
      .accountsStrict({ ...accounts, payer: owner, recipient: owner })
      .instruction();
    expectSameIx(buildCashOutIx(params), alone);
    const sponsored = await method.accountsStrict({ ...accounts, payer, recipient }).instruction();
    expectSameIx(buildCashOutIx({ ...params, payer, recipient }), sponsored);
  });
});

describe("Steal state and events", () => {
  it("names the victim only for a stolen carry", () => {
    const carrying = (kind: object) => ({ carrying: { kind, fromBase: 4 } }) as never;
    expect(stolenFromSeat(carrying({ stolen: {} }))).toBe(4);
    expect(stolenFromSeat(carrying({ bought: {} }))).toBeNull();
    expect(stolenFromSeat({ carrying: null })).toBeNull();
  });

  it("reads CreatureStolen from the program's own logs and ignores a CPI that copies it", () => {
    const event = SNATCHERS_IDL.events.find(({ name }) => name === "CreatureStolen")!;
    const [thief, victim] = [players[1]!, players[4]!];
    const body = getSnatchersCoder().types.encode("creatureStolen", {
      room,
      creatureId: new BN(77),
      fromBase: 4,
      toBase: 1,
      thief,
      victim,
      stealCount: 1,
      committed: true,
    });
    const data = `Program data: ${Buffer.concat([Buffer.from(event.discriminator), body]).toString("base64")}`;
    const id = SNATCHERS_PROGRAM_ID.toBase58();
    const other = Keypair.generate().publicKey.toBase58();
    const cpi = [`Program ${other} invoke [2]`, data, `Program ${other} success`];
    const events = parseCreatureStolen([
      `Program ${id} invoke [1]`,
      ...cpi,
      data,
      `Program ${id} success`,
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ creatureId: 77n, fromBase: 4, toBase: 1, committed: true });
    expect(events[0]!.thief.equals(thief)).toBe(true);
    expect(events[0]!.victim.equals(victim)).toBe(true);
  });
});
