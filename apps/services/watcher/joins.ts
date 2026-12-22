import { SNATCHERS_IDL, type ConnectionManager, type OccupiedSeat } from "sdk";
import type { SdkPublicKey } from "./config.js";
import { encodeBase58 } from "./events.js";
import { readTransactionInstructions } from "./transactionLogs.js";

const SIGNATURE_PAGE_SIZE = 1_000;
/** A seat has a handful of transactions. More than this is spam, and the seat stays unknown. */
const MAX_SIGNATURE_PAGES = 10;
const MAX_JOIN_CANDIDATES = 20;

function getJoinRoomDiscriminator(): Uint8Array {
  const { instructions } = SNATCHERS_IDL as unknown as {
    instructions: Array<{ name: string; discriminator: number[] }>;
  };
  const join = instructions.find((ix) => ix.name.replace(/_/g, "").toLowerCase() === "joinroom");
  if (!join) throw new Error("Snatchers IDL is missing join_room");
  return Uint8Array.from(join.discriminator);
}

const JOIN_ROOM_DISCRIMINATOR = getJoinRoomDiscriminator();

/** Base58 data of `join_room(base_idx)`, exactly as it appears in a transaction. */
export function joinRoomInstructionData(baseIdx: number): string {
  return encodeBase58(Uint8Array.of(...JOIN_ROOM_DISCRIMINATOR, baseIdx));
}

/**
 * Returns the fee payer of the `join_room` transaction that created this seat, or `null` when its
 * L1 history holds no such transaction. Throws when a read fails.
 *
 * The join creates the `PlayerState`, so it is the oldest successful transaction of that account.
 * Others can name the address in a transaction of their own before that, so every candidate is
 * checked against the program, the room, the player and the seat.
 */
export async function findJoinFeePayer(
  connections: ConnectionManager,
  options: {
    readonly programId: SdkPublicKey;
    readonly roomAddress: SdkPublicKey;
    readonly seat: OccupiedSeat;
    readonly commitment: "confirmed" | "finalized";
  },
): Promise<string | null> {
  const { programId, roomAddress, seat, commitment } = options;

  const signatures: string[] = [];
  let before: string | undefined;
  for (let page = 0; ; page++) {
    if (page === MAX_SIGNATURE_PAGES) return null;
    const infos = await connections.withL1Fallback((conn) =>
      conn.getSignaturesForAddress(
        seat.playerAddress,
        { limit: SIGNATURE_PAGE_SIZE, before },
        commitment,
      ),
    );
    for (const info of infos) if (info.err === null) signatures.push(info.signature);
    if (infos.length < SIGNATURE_PAGE_SIZE) break;
    before = infos.at(-1)!.signature;
  }

  const program = programId.toBase58();
  const room = roomAddress.toBase58();
  const authority = seat.authority.toBase58();
  const player = seat.playerAddress.toBase58();
  const data = joinRoomInstructionData(seat.seatIndex);

  for (const signature of signatures.reverse().slice(0, MAX_JOIN_CANDIDATES)) {
    const tx = await connections.withL1Fallback((conn) =>
      readTransactionInstructions(conn, signature, commitment),
    );
    if (!tx) throw new Error(`Transaction ${signature} is not available yet`);
    const joins = tx.instructions.some(
      (ix) =>
        ix.programId === program &&
        ix.data === data &&
        ix.accounts[0] === authority &&
        ix.accounts[1] === room &&
        ix.accounts[2] === player,
    );
    if (joins && tx.err === null) return tx.feePayer;
  }
  return null;
}
