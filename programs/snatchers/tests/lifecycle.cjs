const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { resolve } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { test } = require("node:test");

const mode = process.env.SNATCHERS_E2E;
test("Snatchers round lifecycle with real Ephemeral Rollup delegation", {
  skip: mode !== "local" && mode !== "devnet",
  timeout: 540_000,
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
  const idl = JSON.parse(readFileSync(process.env.SNATCHERS_IDL ?? resolve(__dirname, "../../../target/idl/snatchers.json"), "utf8"));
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
  // Devnet L1 drops unprioritized transactions under load. Pay a small priority fee there
  // and retry expired attempts with a fresh blockhash.
  const l1Priority = local ? [] : [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })];
  const send = async (conn, instructions, signer = creator) => {
    const build = () => new Transaction().add(...(conn === l1 ? l1Priority : []), ...[instructions].flat());
    let transaction = build();
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          return await sendAndConfirmTransaction(conn, transaction, [signer], { commitment: "confirmed" });
        } catch (error) {
          if (attempt >= 3 || !/block height exceeded|has expired/.test(String(error?.message))) throw error;
          t.diagnostic("Retrying expired transaction " + error.signature);
          transaction = build();
        }
      }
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
  // Use the highest accepted slot duration to shorten the local round.
  const msPerSlot = local ? 100 : 10;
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
  // Live crank and VRF: devnet by default. Locally the stack may run without them.
  const useCrank = (process.env.SNATCHERS_E2E_CRANK ?? (local ? "0" : "1")) === "1";
  const meta = (pubkey, isWritable) => ({ pubkey, isSigner: false, isWritable });
  const vrfProgram = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
  const vrfGroup = [
    meta(new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc"), true),
    meta(pda([Buffer.from("identity")]), false),
    meta(vrfProgram, false),
    meta(new PublicKey("SysvarS1otHashes111111111111111111111111111"), false),
    meta(systemProgram, false),
  ];
  const hydraProgram = new PublicKey("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");
  const crank = pda([Buffer.from("crank"), room.toBuffer(), Buffer.alloc(32)], hydraProgram);
  const hydraGroup = [
    meta(crank, true),
    meta(new PublicKey("MagicVau1t999999999999999999999999999999999"), true),
    meta(magicProgram, false),
    meta(hydraProgram, false),
  ];
  await send(er, await erProgram.methods.startRound()
    .accountsStrict({ creator: creator.publicKey, room })
    .remainingAccounts(useCrank ? vrfGroup : [])
    .instruction());
  if (useCrank) {
    const scheduleSignature = await send(er, await erProgram.methods.scheduleCrank()
      .accountsStrict({
        creator: creator.publicKey, room,
        hydra: { crank, vault: hydraGroup[1].pubkey, magicProgram, hydraProgram },
      }).instruction());
    t.diagnostic("ER schedule_crank transaction " + scheduleSignature);
  }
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

  if (useCrank) {
    // Hydra ticks about once per second; spawns need a fulfilled VRF roll first.
    await waitFor("a VRF-rolled creature on the belt via the Hydra crank", async () => {
      const current = await erProgram.account.room.fetch(room);
      return current.conveyor.some((item) => item !== null);
    }, 60_000);
    const live = await erProgram.account.room.fetch(room);
    t.diagnostic("Hydra crank and VRF live: " + live.conveyor.filter((item) => item !== null).length +
      " belt item(s) at slot " + (await er.getSlot()));
  }

  await waitFor("round deadline", async () => (await er.getSlot()) >= started.endSlot.toNumber(), 350_000);
  // With a live crank the final tick rings the bell itself and cancels the crank.
  await new Promise((resolve) => setTimeout(resolve, useCrank ? 5_000 : 0));
  const atBell = await erProgram.account.room.fetch(room);
  if (atBell.state.settling) {
    t.diagnostic("The Hydra crank rang the bell; end_round not needed");
  } else {
    const endSignature = await send(er, await erProgram.methods.endRound()
      .accountsStrict({ payer: creator.publicKey, room })
      .remainingAccounts([
        ...seatAccounts.map((pubkey) => meta(pubkey, true)),
        ...(atBell.crankScheduled ? hydraGroup : []),
      ])
      .instruction());
    t.diagnostic("ER end_round transaction " + endSignature);
  }
  assert.deepEqual((await erProgram.account.room.fetch(room)).state, { settling: {} });

  const release = async (playerMask, baseMask, targets) => {
    const ix = await erProgram.methods.settleRound(playerMask, baseMask)
      .accountsStrict({ payer: creator.publicKey, room, magicContext, magicProgram })
      .remainingAccounts(targets.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })))
      .instruction();
    return send(er, [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ix]);
  };
  const releaseSeats = async (pending, queue) => {
    for (const { index, player, base } of seats) {
      const playerMask = pending.has(player) ? 1 << index : 0;
      const baseMask = pending.has(base) ? 1 << index : 0;
      const targets = [player, base].filter((account) => pending.has(account));
      if (targets.length) await queue(() => release(playerMask, baseMask, targets));
    }
  };
  if (!settleOnL1) {
    await releaseSeats(new Set(seatAccounts), (queue) => queue());
    await release(0, 0, [room]);
    t.diagnostic("ER froze the room and accepted all commit-and-undelegate batches.");
    return;
  }

  await releaseUntilReturned("L1 seat ownership", seatAccounts, releaseSeats);
  await releaseUntilReturned("L1 room ownership", [room],
    (_, queue) => queue(() => release(0, 0, [room])));
  assert.deepEqual((await program.account.room.fetch(room)).state, { settling: {} });
  await send(l1, await program.methods.finalizeRoom()
    .accountsStrict({ creator: creator.publicKey, room })
    .remainingAccounts(seatAccounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })))
    .instruction());
  const finalRoom = await program.account.room.fetch(room);
  assert.deepEqual(finalRoom.state, { ended: {} });
  assert.equal(finalRoom.endSlot.toString(), started.endSlot.toString());
  assert.equal((await program.account.playerState.fetch(seats[0].player)).x, first.x + 1);

  async function releaseUntilReturned(description, targets, submit) {
    let nextAttempt = 0;
    let lastError;
    try {
      await waitFor(description, async () => {
        const infos = await l1.getMultipleAccountsInfo(targets);
        const pending = new Set(targets.filter((_, i) => {
          assert(infos[i]?.owner.equals(program.programId) || infos[i]?.owner.equals(delegationProgram),
            "Unexpected L1 owner for " + targets[i].toBase58());
          return infos[i].owner.equals(delegationProgram);
        }));
        if (pending.size === 0) return true;
        if (Date.now() >= nextAttempt) {
          await submit(pending, async (queue) => {
            try {
              await queue();
            } catch (error) {
              // The ER can reject duplicates while it is still processing an earlier intent.
              lastError = error;
            }
          });
          nextAttempt = Date.now() + 8_000;
        }
        return false;
      }, 75_000);
    } catch (error) {
      if (lastError) t.diagnostic("Last release submission error " + lastError);
      throw error;
    }
  }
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
