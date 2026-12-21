// Loads the built package in plain Node, as apps/bots does, and uses each Anchor import once.
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { buildMovePlayerIx, findRoomPda, getSnatchersCoder } from "../dist/index.js";

const [room] = findRoomPda(1);
const ix = buildMovePlayerIx({
  payer: Keypair.generate().publicKey,
  room,
  x: 1,
  y: 2,
  clientSequence: 3n,
});
const decoded = getSnatchersCoder().instruction.decode(ix.data);
assert.equal(decoded?.name, "movePlayer");
assert.equal(decoded.data.clientSequence.toString(), "3");
console.log("sdk loads in plain Node");
