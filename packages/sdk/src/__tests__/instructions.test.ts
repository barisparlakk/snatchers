import { BN, Program, type Provider } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEVNET_ER_VALIDATOR,
  DELEGATION_PROGRAM_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  SNATCHERS_IDL,
  SNATCHERS_PROGRAM_ID,
  buildAbortRoomIx,
  buildAddBotAuthorityIx,
  buildAssignBotIx,
  buildCrankTickIx,
  buildCreateRoomIx,
  buildDelegateBaseIx,
  buildDelegatePlayerIx,
  buildDelegateRoomIx,
  buildEndRoundIx,
  buildFinalizeRoomIx,
  buildInitConfigIx,
  buildJoinRoomIx,
  buildMovePlayerIx,
  buildProcessUndelegationIx,
  buildRemoveBotAuthorityIx,
  buildScheduleCrankIx,
  buildSettleRoundIx,
  buildStartRoundIx,
  findBasePda,
  findConfigPda,
  findDelegationPdas,
  findPlayerPda,
  findProgramDataPda,
  findRoomPda,
  findUndelegateBufferPda,
  type Snatchers,
} from "../index.js";

function expectSameIx(actual: TransactionInstruction, expected: TransactionInstruction): void {
  expect(actual.programId.equals(expected.programId)).toBe(true);
  expect(actual.data.equals(expected.data)).toBe(true);
  expect(actual.keys).toHaveLength(expected.keys.length);
  for (let i = 0; i < expected.keys.length; i++) {
    expect(actual.keys[i]?.pubkey.toBase58()).toBe(expected.keys[i]?.pubkey.toBase58());
    expect(actual.keys[i]?.isSigner).toBe(expected.keys[i]?.isSigner);
    expect(actual.keys[i]?.isWritable).toBe(expected.keys[i]?.isWritable);
  }
}

describe("Instruction builders match Anchor Program.methods exactly", () => {
  const program = new Program<Snatchers>(
    SNATCHERS_IDL as unknown as Snatchers,
    { connection: null as unknown as Connection } as Provider,
  );
  const creator = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;
  const treasury = Keypair.generate().publicKey;
  const coreCollection = Keypair.generate().publicKey;
  const [config] = findConfigPda();
  const [programData] = findProgramDataPda();
  const [room] = findRoomPda(4);
  const [player] = findPlayerPda(room, authority);
  const [base] = findBasePda(room, 2);

  it("builds init_config", async () => {
    const expected = await program.methods
      .initConfig(treasury, coreCollection)
      .accountsStrict({
        admin: creator,
        programData,
        config,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    const actual = buildInitConfigIx({ admin: creator, treasury, coreCollection });
    expectSameIx(actual, expected);
  });

  it("builds create_room", async () => {
    const expected = await program.methods
      .createRoom(6, true, 50)
      .accountsStrict({
        creator,
        config,
        room,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    const actual = buildCreateRoomIx({
      creator,
      roomId: 4,
      maxPlayers: 6,
      fillWithBots: true,
      msPerSlot: 50,
    });
    expectSameIx(actual, expected);
  });

  it("builds join_room", async () => {
    const expected = await program.methods
      .joinRoom(2)
      .accountsStrict({
        authority,
        room,
        player,
        base,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    const actual = buildJoinRoomIx({ authority, room: 4, baseIdx: 2 });
    expectSameIx(actual, expected);
  });

  it("builds delegate_player, delegate_base, and delegate_room", async () => {
    const playerPdas = findDelegationPdas(player);
    const expectedPlayer = await program.methods
      .delegatePlayer(2)
      .accountsStrict({
        creator,
        room,
        bufferPlayer: playerPdas.buffer,
        delegationRecordPlayer: playerPdas.delegationRecord,
        delegationMetadataPlayer: playerPdas.delegationMetadata,
        player,
        validator: DEFAULT_DEVNET_ER_VALIDATOR,
        ownerProgram: SNATCHERS_PROGRAM_ID,
        delegationProgram: DELEGATION_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    expectSameIx(
      buildDelegatePlayerIx({ creator, room, baseIdx: 2, playerAuthority: authority }),
      expectedPlayer,
    );

    const basePdas = findDelegationPdas(base);
    const expectedBase = await program.methods
      .delegateBase(2)
      .accountsStrict({
        creator,
        room,
        bufferBase: basePdas.buffer,
        delegationRecordBase: basePdas.delegationRecord,
        delegationMetadataBase: basePdas.delegationMetadata,
        base,
        validator: DEFAULT_DEVNET_ER_VALIDATOR,
        ownerProgram: SNATCHERS_PROGRAM_ID,
        delegationProgram: DELEGATION_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    expectSameIx(buildDelegateBaseIx({ creator, room, baseIdx: 2 }), expectedBase);

    const roomPdas = findDelegationPdas(room);
    const expectedRoom = await program.methods
      .delegateRoom()
      .accountsStrict({
        creator,
        bufferRoom: roomPdas.buffer,
        delegationRecordRoom: roomPdas.delegationRecord,
        delegationMetadataRoom: roomPdas.delegationMetadata,
        room,
        validator: DEFAULT_DEVNET_ER_VALIDATOR,
        ownerProgram: SNATCHERS_PROGRAM_ID,
        delegationProgram: DELEGATION_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    expectSameIx(buildDelegateRoomIx({ creator, room }), expectedRoom);
  });

  // Spelled out here rather than built with the SDK helpers, so a wrong order or flag fails.
  const meta = (address: string | PublicKey, isWritable: boolean) => ({
    pubkey: new PublicKey(address),
    isSigner: false,
    isWritable,
  });
  const HYDRA = "eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf";
  const MAGIC_VAULT = "MagicVau1t999999999999999999999999999999999";
  const vrfGroup = [
    meta("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc", true),
    meta(
      PublicKey.findProgramAddressSync([Buffer.from("identity")], SNATCHERS_PROGRAM_ID)[0],
      false,
    ),
    meta("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz", false),
    meta("SysvarS1otHashes111111111111111111111111111", false),
    meta(SystemProgram.programId, false),
  ];
  const crankAddress = PublicKey.findProgramAddressSync(
    [Buffer.from("crank"), room.toBuffer(), Buffer.alloc(32)],
    new PublicKey(HYDRA),
  )[0];
  const hydraGroup = [
    meta(crankAddress, true),
    meta(MAGIC_VAULT, true),
    meta(MAGIC_PROGRAM_ID, false),
    meta(HYDRA, false),
  ];
  const seatMetas = [meta(player, true), meta(base, true)];

  it("builds start_round with and without the VRF request", async () => {
    const start = () => program.methods.startRound().accountsStrict({ creator, room });
    expectSameIx(
      buildStartRoundIx({ creator, room }),
      await start().remainingAccounts(vrfGroup).instruction(),
    );
    expectSameIx(
      buildStartRoundIx({ creator, room, requestVrf: false }),
      await start().instruction(),
    );
  });

  it("builds schedule_crank, crank_tick and end_round with their optional account groups", async () => {
    expectSameIx(
      buildScheduleCrankIx({ creator, room }),
      await program.methods
        .scheduleCrank()
        .accountsStrict({
          creator,
          room,
          hydra: {
            crank: crankAddress,
            vault: new PublicKey(MAGIC_VAULT),
            magicProgram: MAGIC_PROGRAM_ID,
            hydraProgram: new PublicKey(HYDRA),
          },
        })
        .instruction(),
    );

    const seatAccounts = [player, base];
    for (const crankScheduled of [true, false]) {
      const hydra = crankScheduled ? hydraGroup : [];
      for (const requestVrf of [true, false]) {
        expectSameIx(
          buildCrankTickIx({ room, seatAccounts, crankScheduled, requestVrf }),
          await program.methods
            .crankTick()
            .accountsStrict({ room })
            .remainingAccounts([...seatMetas, ...hydra, ...(requestVrf ? vrfGroup : [])])
            .instruction(),
        );
      }
      expectSameIx(
        buildEndRoundIx({ payer: creator, room, seatAccounts, crankScheduled }),
        await program.methods
          .endRound()
          .accountsStrict({ payer: creator, room })
          .remainingAccounts([...seatMetas, ...hydra])
          .instruction(),
      );
    }
  });

  it("builds the bot whitelist and assign_bot instructions", async () => {
    const [config] = findConfigPda();
    const botAuthority = PublicKey.findProgramAddressSync(
      [Buffer.from("bot_authority"), authority.toBuffer()],
      SNATCHERS_PROGRAM_ID,
    )[0];
    expectSameIx(
      buildAddBotAuthorityIx({ admin: creator, authority }),
      await program.methods
        .addBotAuthority(authority)
        .accountsStrict({
          admin: creator,
          config,
          botAuthority,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );
    expectSameIx(
      buildRemoveBotAuthorityIx({ admin: creator, authority }),
      await program.methods
        .removeBotAuthority()
        .accountsStrict({ admin: creator, config, botAuthority })
        .instruction(),
    );
    expectSameIx(
      buildAssignBotIx({ authority, room, baseIdx: 2 }),
      await program.methods
        .assignBot(2)
        .accountsStrict({
          authority,
          botAuthority,
          room,
          player,
          base: findBasePda(room, 2)[0],
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );
  });

  it("builds move_player with and without optional accounts", async () => {
    const expectedPlain = await program.methods
      .movePlayer(320, 240, new BN(7))
      .accountsStrict({
        payer: authority,
        room,
        player,
        sessionToken: null,
        rivalBase: null,
      })
      .instruction();
    expectSameIx(
      buildMovePlayerIx({ payer: authority, room, x: 320, y: 240, clientSequence: 7n }),
      expectedPlain,
    );

    const sessionToken = Keypair.generate().publicKey;
    const [rivalBase] = findBasePda(room, 5);
    const sessionSigner = Keypair.generate().publicKey;
    const expectedWithOptionals = await program.methods
      .movePlayer(340, 240, new BN(8))
      .accountsStrict({
        payer: sessionSigner,
        room,
        player,
        sessionToken,
        rivalBase,
      })
      .instruction();
    expectSameIx(
      buildMovePlayerIx({
        payer: sessionSigner,
        playerAuthority: authority,
        room,
        x: 340,
        y: 240,
        clientSequence: 8n,
        sessionToken,
        rivalBase,
      }),
      expectedWithOptionals,
    );
  });

  it("builds settle_round, abort_room, finalize_room, and process_undelegation", async () => {
    const expectedSettle = await program.methods
      .settleRound(0b000100, 0b000100)
      .accountsStrict({
        payer: creator,
        room,
        magicProgram: MAGIC_PROGRAM_ID,
        magicContext: MAGIC_CONTEXT_ID,
      })
      .remainingAccounts([
        { pubkey: player, isSigner: false, isWritable: true },
        { pubkey: base, isSigner: false, isWritable: true },
      ])
      .instruction();
    expectSameIx(
      buildSettleRoundIx({
        payer: creator,
        room,
        playerMask: 0b000100,
        baseMask: 0b000100,
        targets: [player, base],
      }),
      expectedSettle,
    );

    const expectedAbort = await program.methods
      .abortRoom(0, 0)
      .accountsStrict({
        payer: creator,
        room,
        magicProgram: MAGIC_PROGRAM_ID,
        magicContext: MAGIC_CONTEXT_ID,
      })
      .remainingAccounts([{ pubkey: room, isSigner: false, isWritable: true }])
      .instruction();
    expectSameIx(
      buildAbortRoomIx({
        payer: creator,
        room,
        playerMask: 0,
        baseMask: 0,
        targets: [room],
      }),
      expectedAbort,
    );

    const expectedFinalize = await program.methods
      .finalizeRoom()
      .accountsStrict({ creator, room })
      .remainingAccounts([
        { pubkey: player, isSigner: false, isWritable: false },
        { pubkey: base, isSigner: false, isWritable: false },
      ])
      .instruction();
    expectSameIx(
      buildFinalizeRoomIx({ creator, room, seatAccounts: [player, base] }),
      expectedFinalize,
    );

    const [undelegateBuffer] = findUndelegateBufferPda(room);
    const seeds = [Buffer.from("room"), new BN(4).toArrayLike(Buffer, "le", 8)];
    const expectedUndelegate = await program.methods
      .processUndelegation(seeds)
      .accountsStrict({
        baseAccount: room,
        buffer: undelegateBuffer,
        payer: creator,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    expectSameIx(
      buildProcessUndelegationIx({ baseAccount: room, payer: creator, accountSeeds: seeds }),
      expectedUndelegate,
    );
  });
});
