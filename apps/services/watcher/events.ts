import {
  DELEGATION_PROGRAM_ID,
  SNATCHERS_IDL,
  SNATCHERS_PROGRAM_ID,
  getSnatchersCoder,
  parseCreatureStolen,
  type CreatureStolenEvent,
} from "sdk";
import {
  MAX_PLAYERS,
  MUTATIONS,
  RARITIES,
  SPECIES,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import { toSdkPublicKey, type SdkPublicKey } from "./config.js";
import type { TransactionInstruction } from "./transactionLogs.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Minimal base58 encoder for account discriminators used in RPC `memcmp` filters. */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros++;
  }
  const digits = [0];
  for (let i = leadingZeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j]! << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(leadingZeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]!];
  }
  return out;
}

function getRoomDiscriminatorBytes(): Uint8Array {
  const accounts = (SNATCHERS_IDL as { accounts?: Array<{ name: string; discriminator?: number[] }> })
    .accounts;
  const room = accounts?.find((entry) => entry.name.toLowerCase() === "room");
  if (!room?.discriminator || room.discriminator.length !== 8) {
    throw new Error("Snatchers IDL is missing the 8-byte Room account discriminator");
  }
  return Uint8Array.from(room.discriminator);
}

/** 8-byte Anchor account discriminator for `Room`. */
export const ROOM_DISCRIMINATOR_BYTES: Uint8Array = getRoomDiscriminatorBytes();
/** Base58-encoded `Room` discriminator for Solana `memcmp` filters at offset 0. */
export const ROOM_DISCRIMINATOR_B58: string = encodeBase58(ROOM_DISCRIMINATOR_BYTES);

/** 8-byte discriminator of a program instruction, by its name without underscores. */
export function getInstructionDiscriminator(name: string): Uint8Array {
  const { instructions } = SNATCHERS_IDL as unknown as {
    instructions: Array<{ name: string; discriminator: number[] }>;
  };
  const found = instructions.find((ix) => ix.name.replace(/_/g, "").toLowerCase() === name);
  if (!found) throw new Error(`Snatchers IDL is missing the instruction ${name}`);
  return Uint8Array.from(found.discriminator);
}

const TAG_DISCRIMINATOR = getInstructionDiscriminator("tag");

/** Base58 data of `tag(carrier_base_idx)`, exactly as it appears in a transaction. */
export function tagInstructionData(carrierSeat: number): string {
  return encodeBase58(Uint8Array.of(...TAG_DISCRIMINATOR, carrierSeat));
}

const CARRIER_SEAT_BY_TAG_DATA = new Map(
  Array.from({ length: MAX_PLAYERS }, (_, seat) => [tagInstructionData(seat), seat]),
);

export interface TagInstruction {
  readonly carrierSeat: number;
  /** Address of the tagger's `PlayerState`. */
  readonly taggerPlayer: string;
}

/** Finds the tags of one room. The program has no event for them, so the instruction is read. */
export function parseTags(
  instructions: readonly TransactionInstruction[],
  roomAddress: string,
  programId: SdkPublicKey = SNATCHERS_PROGRAM_ID,
): TagInstruction[] {
  const program = programId.toBase58();
  return instructions.flatMap(({ programId: owner, accounts, data }) => {
    const [, room, taggerPlayer] = accounts;
    const carrierSeat = CARRIER_SEAT_BY_TAG_DATA.get(data);
    if (owner !== program || room !== roomAddress) return [];
    if (carrierSeat === undefined || taggerPlayer === undefined) return [];
    return [{ carrierSeat, taggerPlayer }];
  });
}

/** A creature cashed out to a Metaplex Core NFT on L1 (`cash_out.rs`). */
export interface CreatureCashedOutEvent {
  readonly room: SdkPublicKey;
  readonly creatureId: bigint;
  readonly owner: SdkPublicKey;
  readonly recipient: SdkPublicKey;
  readonly asset: SdkPublicKey;
}

const INVOKE_RE = /^Program (\w{32,44}) invoke \[\d+\]$/;
const EXIT_RE = /^Program (\w{32,44}) (success|failed)/;
const DATA_PREFIX = "Program data: ";

/**
 * Parses `CreatureStolen` events from ER transaction logs via the SDK parser.
 * Only events emitted directly by `programId` are accepted.
 */
export function parseStealEvents(
  logs: readonly string[],
  programId: SdkPublicKey = SNATCHERS_PROGRAM_ID,
): CreatureStolenEvent[] {
  return parseCreatureStolen(logs, programId);
}

/**
 * Parses `CreatureCashedOut` events from L1 transaction logs using Anchor's event coder.
 * Tracks the CPI program invocation stack so a CPI cannot spoof an event from `programId`.
 */
export function parseCreatureCashedOut(
  logs: readonly string[],
  programId: SdkPublicKey = SNATCHERS_PROGRAM_ID,
): CreatureCashedOutEvent[] {
  const expectedId = programId.toBase58();
  const stack: string[] = [];
  const events: CreatureCashedOutEvent[] = [];

  for (const line of logs) {
    const invoked = INVOKE_RE.exec(line)?.[1];
    if (invoked) {
      stack.push(invoked);
    } else if (EXIT_RE.test(line)) {
      stack.pop();
    } else if (line.startsWith(DATA_PREFIX) && stack.at(-1) === expectedId) {
      let decoded: ReturnType<ReturnType<typeof getSnatchersCoder>["events"]["decode"]>;
      try {
        decoded = getSnatchersCoder().events.decode(line.slice(DATA_PREFIX.length));
      } catch {
        continue;
      }
      if (decoded?.name !== "creatureCashedOut") continue;
      const raw = decoded.data as unknown as {
        room: SdkPublicKey | string;
        creatureId: { toString(base?: number): string };
        owner: SdkPublicKey | string;
        recipient: SdkPublicKey | string;
        asset: SdkPublicKey | string;
      };
      events.push({
        room: toSdkPublicKey(raw.room),
        creatureId: BigInt(raw.creatureId.toString(10)),
        owner: toSdkPublicKey(raw.owner),
        recipient: toSdkPublicKey(raw.recipient),
        asset: toSdkPublicKey(raw.asset),
      });
    }
  }

  return events;
}

/**
 * Returns true if L1 transaction logs indicate a settlement/finalization or ER->L1 commit
 * transaction (as opposed to lobby creation/joining/delegation or cash-out).
 */
export function isL1CommitOrFinalizeLog(
  logs: readonly string[],
  programId: SdkPublicKey = SNATCHERS_PROGRAM_ID,
  delegationProgramId: SdkPublicKey = DELEGATION_PROGRAM_ID,
): boolean {
  const programStr = programId.toBase58();
  const delegationStr = delegationProgramId.toBase58();
  let sawProgram = false;
  let sawDelegation = false;
  let sawFinalize = false;
  let sawCommitOrUndelegate = false;
  let sawLobbySetup = false;

  for (const line of logs) {
    if (line.includes(programStr)) sawProgram = true;
    if (line.includes(delegationStr)) sawDelegation = true;
    if (line.includes("Instruction: FinalizeRoom")) sawFinalize = true;
    if (
      line.includes("Instruction: Commit") ||
      line.includes("Instruction: Undelegate") ||
      line.includes("Instruction: ProcessUndelegation") ||
      line.includes("Instruction: Callback")
    ) {
      sawCommitOrUndelegate = true;
    }
    if (
      line.includes("Instruction: CreateRoom") ||
      line.includes("Instruction: JoinRoom") ||
      line.includes("Instruction: AssignBot") ||
      line.includes("Instruction: DelegateRoom") ||
      line.includes("Instruction: DelegatePlayer") ||
      line.includes("Instruction: DelegateBase")
    ) {
      sawLobbySetup = true;
    }
  }

  if (sawProgram && sawFinalize) {
    return true;
  }
  if (sawDelegation && sawCommitOrUndelegate && !sawLobbySetup) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Metaplex Core AssetV1 + Attributes plugin decoder (matches cash_out.rs)
// ---------------------------------------------------------------------------

const CORE_KEY_ASSET_V1 = 1;
const CORE_KEY_PLUGIN_HEADER = 3;
const PLUGIN_ATTRIBUTES = 6;
const MAX_ATTRIBUTES = 32;
const PUBKEY_BYTES = 32;
const MAX_NAME_BYTES = 1024;
const MAX_URI_BYTES = 4096;

class BoundsCheckedReader {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private take(length: number, field: string): number {
    const start = this.offset;
    if (start + length > this.data.length) {
      throw new Error(`Core asset ends inside ${field}`);
    }
    this.offset = start + length;
    return start;
  }

  get isAtEnd(): boolean {
    return this.offset >= this.data.length;
  }

  u8(field: string): number {
    return this.view.getUint8(this.take(1, field));
  }

  u32(field: string): number {
    return this.view.getUint32(this.take(4, field), true);
  }

  u64(field: string): bigint {
    return this.view.getBigUint64(this.take(8, field), true);
  }

  skip(length: number, field: string): void {
    this.take(length, field);
  }

  text(field: string, maxBytes: number): string {
    const length = this.u32(field);
    if (length > maxBytes) {
      throw new Error(`Core asset ${field} length ${length} exceeds max ${maxBytes}`);
    }
    const start = this.take(length, field);
    return new TextDecoder("utf-8", { fatal: true }).decode(
      this.data.subarray(start, start + length),
    );
  }
}

/**
 * Decodes the Metaplex Core `Attributes` plugin appended by `cash_out.rs` on L1.
 * Returns an empty map if the asset has no Attributes plugin, or throws on malformed bytes.
 */
export function decodeCoreAssetAttributes(data: Uint8Array): ReadonlyMap<string, string> {
  const reader = new BoundsCheckedReader(data);
  if (reader.u8("key") !== CORE_KEY_ASSET_V1) {
    throw new Error("Not a Metaplex Core AssetV1 account");
  }
  reader.skip(PUBKEY_BYTES, "owner");
  const authTag = reader.u8("update authority");
  if (authTag === 1 || authTag === 2) {
    reader.skip(PUBKEY_BYTES, "update authority address");
  } else if (authTag !== 0) {
    throw new Error(`Unknown Core Asset update authority tag ${authTag}`);
  }
  reader.text("name", MAX_NAME_BYTES);
  reader.text("uri", MAX_URI_BYTES);
  const seqTag = reader.u8("seq");
  if (seqTag === 1) {
    reader.u64("seq value");
  } else if (seqTag !== 0) {
    throw new Error(`Unknown Core Asset seq option tag ${seqTag}`);
  }

  const traits = new Map<string, string>();
  if (reader.isAtEnd || reader.u8("plugin header") !== CORE_KEY_PLUGIN_HEADER) {
    return traits;
  }
  reader.u64("plugin registry offset");
  if (reader.isAtEnd || reader.u8("plugin kind") !== PLUGIN_ATTRIBUTES) {
    return traits;
  }
  const count = reader.u32("attribute count");
  if (count > MAX_ATTRIBUTES) {
    throw new Error(`Core Asset attribute count ${count} exceeds max ${MAX_ATTRIBUTES}`);
  }
  for (let i = 0; i < count; i++) {
    const key = reader.text("trait key", MAX_NAME_BYTES);
    const val = reader.text("trait value", MAX_NAME_BYTES);
    traits.set(key, val);
  }
  return traits;
}

export interface RecoveredCreatureTraits {
  readonly species: SpeciesId;
  readonly rarity: RarityId;
  readonly mutation: MutationId;
}

function normalizeLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

const SPECIES_ID_BY_LABEL = new Map<string, SpeciesId>(
  SPECIES.flatMap((entry) => [
    [normalizeLabel(entry.name), entry.id],
    [normalizeLabel(entry.key.replace(/_/g, " ")), entry.id],
  ]),
);

const RARITY_ID_BY_LABEL = new Map<string, RarityId>(
  RARITIES.flatMap((entry) => [
    [normalizeLabel(entry.name), entry.id],
    [normalizeLabel(entry.key), entry.id],
  ]),
);

const MUTATION_ID_BY_LABEL = new Map<string, MutationId>(
  MUTATIONS.flatMap((entry) => [
    [normalizeLabel(entry.name), entry.id],
    [normalizeLabel(entry.key), entry.id],
  ]),
);

/**
 * Maps `cash_out.rs` Metaplex Core `Attributes` ("Species", "Rarity", "Mutation") back to
 * numeric IDs defined in `packages/shared`. Returns `null` if any trait is missing or unknown.
 */
export function creatureTraitsFromAttributes(
  attrs: ReadonlyMap<string, string>,
): RecoveredCreatureTraits | null {
  const speciesRaw = attrs.get("Species");
  const rarityRaw = attrs.get("Rarity");
  const mutationRaw = attrs.get("Mutation");
  if (!speciesRaw || !rarityRaw || !mutationRaw) {
    return null;
  }
  const species = SPECIES_ID_BY_LABEL.get(normalizeLabel(speciesRaw));
  const rarity = RARITY_ID_BY_LABEL.get(normalizeLabel(rarityRaw));
  const mutation = MUTATION_ID_BY_LABEL.get(normalizeLabel(mutationRaw));
  if (species === undefined || rarity === undefined || mutation === undefined) {
    return null;
  }
  return { species, rarity, mutation };
}
