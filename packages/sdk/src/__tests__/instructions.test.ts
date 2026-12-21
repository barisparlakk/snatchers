import { BN, Program, type Provider } from "@coral-xyz/anchor";
import {
  Keypair,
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

  it("builds start_round and end_round", async () => {
    const expectedStart = await program.methods
      .startRound()
      .accountsStrict({ creator, room })
      .instruction();
    expectSameIx(buildStartRoundIx({ creator, room }), expectedStart);

    const expectedEnd = await program.methods
      .endRound()
      .accountsStrict({ payer: creator, room })
      .instruction();
    expectSameIx(buildEndRoundIx({ payer: creator, room }), expectedEnd);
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
