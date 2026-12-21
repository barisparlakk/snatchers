const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { test } = require("node:test");

const mode = process.env.SNATCHERS_E2E;
test("Snatchers round lifecycle with real Ephemeral Rollup delegation", {
  skip: mode !== "local" && mode !== "devnet",
  timeout: 480_000,
}, async (t) => {
  const { AnchorProvider, Program, Wallet } = require("@coral-xyz/anchor");
  const {
    ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction,
    sendAndConfirmTransaction,
  } = require("@solana/web3.js");
  const local = mode === "local";
  const settleOnL1 = !local || process.env.SNATCHERS_REQUIRE_L1 === "1";
  const walletPath = process.env.SNATCHERS_E2E_WALLET ?? resolve(homedir(), ".config/solana/id.json");
  const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8"))));
  const idl = JSON.parse(readFileSync(resolve(__dirname, "../../../target/idl/snatchers.json"), "utf8"));
  const game = JSON.parse(readFileSync(resolve(__dirname, "../../../packages/shared/game-config.json"), "utf8"));
  const l1 = new Connection(process.env.SNATCHERS_L1_RPC ?? (local
    ? "http://127.0.0.1:8899"
    : "https://rpc.magicblock.app/devnet"), "confirmed");
  const er = new Connection(process.env.SNATCHERS_ER_RPC ?? (local
    ? "http://127.0.0.1:7799"
    : "https://devnet-eu.magicblock.app"), "confirmed");
  const program = new Program(idl, new AnchorProvider(l1, new Wallet(creator), {}));
  const validator = new PublicKey(process.env.SNATCHERS_ER_VALIDATOR ?? (local
    ? "mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev"
    : "MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e"));
  const delegationProgram = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
  const magicProgram = new PublicKey("Magic11111111111111111111111111111111111111");
  const magicContext = new PublicKey("MagicContext1111111111111111111111111111111");

  const pda = (seeds, owner = program.programId) => PublicKey.findProgramAddressSync(seeds, owner)[0];
  const systemProgram = SystemProgram.programId;
  const send = async (conn, instructions, signer = creator) => {
    const transaction = new Transaction().add(...[instructions].flat());
    try {
      return await sendAndConfirmTransaction(conn, transaction, [signer], { commitment: "confirmed" });
    } catch (error) {
      try {
        const simulation = await conn.simulateTransaction(transaction, [signer]);
        t.diagnostic((simulation.value.logs ?? []).join("\n"));
      } catch (simulationError) {
        t.diagnostic(String(simulationError));
      }
      throw error;
    }
  };
  const config = pda([Buffer.from("config")]);
  if (!(await l1.getAccountInfo(config))) {
    const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
    const programData = pda([program.programId.toBuffer()], loader);
    const collectionAddress = process.env.SNATCHERS_E2E_CORE_COLLECTION;
    assert(local || collectionAddress, "Initialize devnet Config or supply SNATCHERS_E2E_CORE_COLLECTION.");
    const coreCollection = local ? creator.publicKey : new PublicKey(collectionAddress);
    const treasury = !local && process.env.SNATCHERS_E2E_TREASURY
      ? new PublicKey(process.env.SNATCHERS_E2E_TREASURY)
      : creator.publicKey;
    await send(l1, await program.methods.initConfig(treasury, coreCollection)
      .accountsStrict({ admin: creator.publicKey, config, programData, systemProgram }).instruction());
  }

  const { nextRoomId } = await program.account.config.fetch(config);
  const room = pda([Buffer.from("room"), nextRoomId.toArrayLike(Buffer, "le", 8)]);
  const maxPlayers = game.session.maxPlayers;
  // Use a short round locally while exercising slot-duration conversion through the production entry point.
  const msPerSlot = local ? 3_000 : 10;
  await send(l1, await program.methods.createRoom(maxPlayers, false, msPerSlot)
    .accountsStrict({ creator: creator.publicKey, config, room, systemProgram }).instruction());

  const seats = Array.from({ length: maxPlayers }, (_, index) => {
    const signer = index === 0 ? creator : Keypair.generate();
    return {
      index,
      signer,
      player: pda([Buffer.from("player"), room.toBuffer(), signer.publicKey.toBuffer()]),
      base: pda([Buffer.from("base"), room.toBuffer(), Buffer.from([index])]),
    };
  });
  const funding = new Transaction().add(...seats.slice(1).map(({ signer }) => SystemProgram.transfer({
    fromPubkey: creator.publicKey,
    toPubkey: signer.publicKey,
    lamports: 10_000_000,
  })));
  await sendAndConfirmTransaction(l1, funding, [creator], { commitment: "confirmed" });
  for (const { index, signer, player, base } of seats) {
    await send(l1, await program.methods.joinRoom(index).accountsStrict({
      authority: signer.publicKey, room, player, base, systemProgram,
    }).instruction(), signer);
  }
  assert.deepEqual((await program.account.room.fetch(room)).state, { lobby: {} });

  const delegate = (builder, account, field) => {
    const target = account.toBuffer();
    return builder.accountsStrict({
      creator: creator.publicKey, room, validator, delegationProgram, systemProgram,
      ownerProgram: program.programId,
      [field]: account,
      ["buffer" + upperFirst(field)]: pda([Buffer.from("buffer"), target]),
      ["delegationRecord" + upperFirst(field)]: pda([Buffer.from("delegation"), target], delegationProgram),
      ["delegationMetadata" + upperFirst(field)]: pda([Buffer.from("delegation-metadata"), target], delegationProgram),
    }).instruction();
  };
  for (const { index, player, base } of seats) {
    await send(l1, await delegate(program.methods.delegatePlayer(index), player, "player"));
    await send(l1, await delegate(program.methods.delegateBase(index), base, "base"));
  }
  await send(l1, await delegate(program.methods.delegateRoom(), room, "room"));

  const seatAccounts = seats.flatMap(({ player, base }) => [player, base]);
  const allAccounts = [room, ...seatAccounts];
  await waitFor("L1 delegation ownership", async () => {
    const infos = await l1.getMultipleAccountsInfo(allAccounts);
    return infos.every((account) => account?.owner.equals(delegationProgram));
  });
  await waitFor("ER hydration", async () => {
    const infos = await er.getMultipleAccountsInfo(allAccounts);
    return infos.every((account) => account?.owner.equals(program.programId));
  });

  const erProgram = new Program(idl, new AnchorProvider(er, new Wallet(creator), {}));
  await send(er, await erProgram.methods.startRound()
    .accountsStrict({ creator: creator.publicKey, room }).instruction());
  const started = await erProgram.account.room.fetch(room);
  assert.deepEqual(started.state, { running: {} });
  assert.equal(started.endSlot.sub(started.startSlot).toNumber(),
    Math.max(1, Math.round(game.session.roundDurationMs / msPerSlot)));

  const first = await erProgram.account.playerState.fetch(seats[0].player);
  const { BN } = require("@coral-xyz/anchor");
  await send(er, await erProgram.methods.movePlayer(first.x + 1, first.y, new BN(1))
    .accountsStrict({
      payer: creator.publicKey, room, player: seats[0].player, sessionToken: null, rivalBase: null,
    }).instruction());
  assert.equal((await erProgram.account.playerState.fetch(seats[0].player)).x, first.x + 1);

  await waitFor("round deadline", async () => (await er.getSlot()) >= started.endSlot.toNumber(), 350_000);
  const endRound = await erProgram.methods.endRound()
    .accountsStrict({ payer: creator.publicKey, room, magicContext, magicProgram })
    .remainingAccounts(seatAccounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })))
    .instruction();
  const endSignature = await send(er, [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), endRound]);
  t.diagnostic("ER end_round transaction " + endSignature);
  if (!settleOnL1) {
    assert.deepEqual((await erProgram.account.room.fetch(room)).state, { ended: {} });
    t.diagnostic("ER froze the room and accepted the commit-and-undelegate intent. L1 settlement check disabled.");
    return;
  }

  await waitFor("L1 ownership to return after commit and undelegate", async () => {
    const infos = await l1.getMultipleAccountsInfo(allAccounts);
    return infos.every((account) => account?.owner.equals(program.programId));
  }, 90_000);
  const finalRoom = await program.account.room.fetch(room);
  assert.deepEqual(finalRoom.state, { ended: {} });
  assert.equal(finalRoom.endSlot.toString(), started.endSlot.toString());
  assert.equal((await program.account.playerState.fetch(seats[0].player)).x, first.x + 1);
});

function upperFirst(value) {
  return value[0].toUpperCase() + value.slice(1);
}

async function waitFor(description, predicate, timeout = 30_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await predicate()) return;
    await delay(250);
  }
  assert.fail("Timed out waiting for " + description);
}
