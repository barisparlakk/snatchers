import { readFileSync } from "node:fs";
import process from "node:process";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ConnectionManager,
  DEFAULT_ER_RPC_URL,
  DEFAULT_ER_WS_URL,
  DEFAULT_L1_RPC_URL,
  buildJoinRoomIx,
  createKeypairSigner,
  getRoomStateName,
  isSnatchersError,
  resolveRoomAddress,
  sendAndConfirm,
  subscribeRoom,
  type RoomSnapshot,
} from "../dist/index.js";

function parseRoomArg(raw: string): bigint | PublicKey {
  if (/^\d+$/.test(raw)) {
    return BigInt(raw);
  }
  return new PublicKey(raw);
}

function loadKeypair(path: string): Keypair {
  const bytes = JSON.parse(readFileSync(path, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

function formatSnapshot(snapshot: RoomSnapshot): string {
  const time = new Date(snapshot.timestampMs).toISOString();
  const header = `[${time}] update=${snapshot.updatedKind} slot=${snapshot.slot} room=${snapshot.roomAddress.toBase58()}`;

  if (!snapshot.room) {
    return `${header}\n  Room account not found yet.`;
  }

  const state = getRoomStateName(snapshot.room.state);
  const lines = [
    header,
    `  id=${snapshot.room.id.toString()} state=${state} tick=${snapshot.room.tick.toString()} slots=${snapshot.room.startSlot.toString()}..${snapshot.room.endSlot.toString()} players=${snapshot.players.size}/${snapshot.room.maxPlayers}`,
  ];

  const sortedSeats = [...new Set([...snapshot.players.keys(), ...snapshot.bases.keys()])].sort(
    (a, b) => a - b,
  );

  for (const seat of sortedSeats) {
    const p = snapshot.players.get(seat);
    const b = snapshot.bases.get(seat);
    const playerDesc = p
      ? `pos=(${p.state.x},${p.state.y}) cash=${p.state.cash.toString()} seq=${p.state.lastMoveSequence.toString()} carrying=${p.state.carrying ? `#${p.state.carrying.creature.id.toString()}` : "none"}`
      : "player=pending";
    const occupiedPedestals = b
      ? b.state.pedestals.filter((slotItem) => slotItem !== null).length
      : 0;
    const baseDesc = b
      ? `pedestals=${occupiedPedestals}/6 lockUntil=${b.state.lockUntilSlot.toString()}`
      : "base=pending";
    lines.push(`  seat[${seat}] ${playerDesc} | ${baseDesc}`);
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const roomEnv = process.env.ROOM_ID?.trim();
  if (!roomEnv) {
    console.error("ROOM_ID env variable is required (numeric room id or base58 room pubkey).");
    console.error("Example: ROOM_ID=0 node packages/sdk/examples/watch-room.ts");
    process.exit(1);
  }

  const roomTarget = parseRoomArg(roomEnv);
  const l1RpcUrl = process.env.L1_RPC_URL ?? DEFAULT_L1_RPC_URL;
  const erRpcUrl = process.env.ER_RPC_URL ?? DEFAULT_ER_RPC_URL;
  const erWsUrl = process.env.ER_WS_URL ?? DEFAULT_ER_WS_URL;
  const watchLayer = process.env.WATCH_LAYER === "l1" ? "l1" : "er";

  const connections = new ConnectionManager({
    l1RpcUrl,
    erRpcUrl,
    erWsUrl,
  });

  const roomAddress = resolveRoomAddress(roomTarget);

  // Optional join before watching: only loads a keypair from disk when JOIN_BASE_IDX is set.
  const joinBaseRaw = process.env.JOIN_BASE_IDX?.trim();
  if (joinBaseRaw !== undefined && joinBaseRaw !== "") {
    const keypairPath = process.env.KEYPAIR_PATH?.trim();
    if (!keypairPath) {
      console.error("KEYPAIR_PATH env variable is required when JOIN_BASE_IDX is set.");
      process.exit(1);
    }
    const baseIdx = Number.parseInt(joinBaseRaw, 10);
    const signer = createKeypairSigner(loadKeypair(keypairPath));
    const ix = buildJoinRoomIx({
      authority: signer.publicKey,
      room: roomAddress,
      baseIdx,
    });
    try {
      const sig = await sendAndConfirm({
        connections,
        layer: "l1",
        signer,
        instructions: ix,
      });
      console.log(`Joined room ${roomAddress.toBase58()} at base ${baseIdx}: ${sig}`);
    } catch (err) {
      if (isSnatchersError(err)) {
        console.error(`join_room failed (${err.errorName}): ${err.programMessage}`);
      } else {
        console.error("join_room failed:", err);
      }
      process.exit(1);
    }
  }

  console.log(
    `Watching room ${roomAddress.toBase58()} on ${watchLayer.toUpperCase()} (${watchLayer === "er" ? erWsUrl : l1RpcUrl})...`,
  );

  const unsubscribe = subscribeRoom(
    roomAddress,
    (snapshot) => {
      console.log(formatSnapshot(snapshot));
    },
    {
      connection: watchLayer === "er" ? connections.er : connections.l1,
      onError: (err) => {
        console.error("Subscription error:", err);
      },
    },
  );

  const shutdown = async () => {
    console.log("\nUnsubscribing...");
    await unsubscribe();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

void main();
