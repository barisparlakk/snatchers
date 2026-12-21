import { BN } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  BPF_LOADER_UPGRADEABLE_ID,
  DELEGATION_PROGRAM_ID,
  SNATCHERS_PROGRAM_ID,
  findBasePda,
  findBufferPda,
  findConfigPda,
  findDelegationMetadataPda,
  findDelegationPdas,
  findDelegationRecordPda,
  findPlayerPda,
  findProgramDataPda,
  findRoomPda,
  findUndelegateBufferPda,
  resolveRoomAddress,
  u64ToLeBytes,
} from "../index.js";

describe("PDA helpers", () => {
  it("derives Config PDA matching PublicKey.findProgramAddressSync", () => {
    const expected = PublicKey.findProgramAddressSync(
      [Buffer.from("config")],
      SNATCHERS_PROGRAM_ID,
    );
    const actual = findConfigPda();
    expect(actual[0].equals(expected[0])).toBe(true);
    expect(actual[1]).toBe(expected[1]);
  });

  it("derives Room PDA for number, bigint, and BN room IDs", () => {
    for (const id of [0, 1, 42, 123456789]) {
      const expected = PublicKey.findProgramAddressSync(
        [Buffer.from("room"), new BN(id).toArrayLike(Buffer, "le", 8)],
        SNATCHERS_PROGRAM_ID,
      );
      expect(findRoomPda(id)[0].equals(expected[0])).toBe(true);
      expect(findRoomPda(BigInt(id))[0].equals(expected[0])).toBe(true);
      expect(findRoomPda(new BN(id))[0].equals(expected[0])).toBe(true);
    }

    const largeId = 0x0102_0304_0506_0708n;
    const expectedLarge = PublicKey.findProgramAddressSync(
      [Buffer.from("room"), new BN(largeId.toString()).toArrayLike(Buffer, "le", 8)],
      SNATCHERS_PROGRAM_ID,
    );
    expect(findRoomPda(largeId)[0].equals(expectedLarge[0])).toBe(true);
  });

  it("derives PlayerState PDA matching PublicKey.findProgramAddressSync", () => {
    const [room] = findRoomPda(7);
    const authority = Keypair.generate().publicKey;
    const expected = PublicKey.findProgramAddressSync(
      [Buffer.from("player"), room.toBuffer(), authority.toBuffer()],
      SNATCHERS_PROGRAM_ID,
    );
    const actual = findPlayerPda(room, authority);
    expect(actual[0].equals(expected[0])).toBe(true);
    expect(actual[1]).toBe(expected[1]);
  });

  it("derives Base PDA for each base index matching PublicKey.findProgramAddressSync", () => {
    const [room] = findRoomPda(99);
    for (let idx = 0; idx < 6; idx++) {
      const expected = PublicKey.findProgramAddressSync(
        [Buffer.from("base"), room.toBuffer(), Buffer.from([idx])],
        SNATCHERS_PROGRAM_ID,
      );
      const actual = findBasePda(room, idx);
      expect(actual[0].equals(expected[0])).toBe(true);
      expect(actual[1]).toBe(expected[1]);
    }
  });

  it("derives programData and MagicBlock delegation/undelegation PDAs", () => {
    const target = Keypair.generate().publicKey;

    const expectedProgramData = PublicKey.findProgramAddressSync(
      [SNATCHERS_PROGRAM_ID.toBuffer()],
      BPF_LOADER_UPGRADEABLE_ID,
    );
    expect(findProgramDataPda()[0].equals(expectedProgramData[0])).toBe(true);

    const expectedBuffer = PublicKey.findProgramAddressSync(
      [Buffer.from("buffer"), target.toBuffer()],
      SNATCHERS_PROGRAM_ID,
    );
    const expectedRecord = PublicKey.findProgramAddressSync(
      [Buffer.from("delegation"), target.toBuffer()],
      DELEGATION_PROGRAM_ID,
    );
    const expectedMetadata = PublicKey.findProgramAddressSync(
      [Buffer.from("delegation-metadata"), target.toBuffer()],
      DELEGATION_PROGRAM_ID,
    );
    const expectedUndelegate = PublicKey.findProgramAddressSync(
      [Buffer.from("undelegate-buffer"), target.toBuffer()],
      DELEGATION_PROGRAM_ID,
    );

    expect(findBufferPda(target)[0].equals(expectedBuffer[0])).toBe(true);
    expect(findDelegationRecordPda(target)[0].equals(expectedRecord[0])).toBe(true);
    expect(findDelegationMetadataPda(target)[0].equals(expectedMetadata[0])).toBe(true);
    expect(findUndelegateBufferPda(target)[0].equals(expectedUndelegate[0])).toBe(true);

    const bundle = findDelegationPdas(target);
    expect(bundle.buffer.equals(expectedBuffer[0])).toBe(true);
    expect(bundle.delegationRecord.equals(expectedRecord[0])).toBe(true);
    expect(bundle.delegationMetadata.equals(expectedMetadata[0])).toBe(true);
  });

  it("validates u64 and u8 inputs and resolves room addresses", () => {
    expect(() => u64ToLeBytes(-1)).toThrow(RangeError);
    expect(() => u64ToLeBytes(-1n)).toThrow(RangeError);
    expect(() => u64ToLeBytes(1.5)).toThrow(RangeError);
    expect(() => u64ToLeBytes(1n << 64n)).toThrow(RangeError);
    expect(() => findBasePda(PublicKey.default, -1)).toThrow(RangeError);
    expect(() => findBasePda(PublicKey.default, 256)).toThrow(RangeError);

    const [derived] = findRoomPda(12);
    expect(resolveRoomAddress(12).equals(derived)).toBe(true);
    expect(resolveRoomAddress(derived).equals(derived)).toBe(true);
  });
});
