import { PublicKey } from "@solana/web3.js";
import { SNATCHERS_IDL } from "./idl/index.js";

const encoder = new TextEncoder();

export const SNATCHERS_PROGRAM_ID = new PublicKey(SNATCHERS_IDL.address);
export const DELEGATION_PROGRAM_ID = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
export const MAGIC_PROGRAM_ID = new PublicKey("Magic11111111111111111111111111111111111111");
export const MAGIC_CONTEXT_ID = new PublicKey("MagicContext1111111111111111111111111111111");
export const BPF_LOADER_UPGRADEABLE_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111",
);

export const DEFAULT_DEVNET_ER_VALIDATOR = new PublicKey(
  "MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e",
);
export const DEFAULT_LOCAL_ER_VALIDATOR = new PublicKey(
  "mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev",
);

export const DEFAULT_L1_RPC_URL = "https://api.devnet.solana.com";
export const DEFAULT_ER_RPC_URL = "https://devnet-eu.magicblock.app";
export const DEFAULT_ER_WS_URL = "wss://devnet-eu.magicblock.app";

export const MAX_PLAYERS_PER_ROOM = 6;
export const MAX_SEAT_ACCOUNTS_PER_BATCH = 2;
export const DEFAULT_SETTLE_COMPUTE_UNIT_LIMIT = 600_000;

export const CONFIG_SEED: Uint8Array = encoder.encode("config");
export const ROOM_SEED: Uint8Array = encoder.encode("room");
export const PLAYER_SEED: Uint8Array = encoder.encode("player");
export const BASE_SEED: Uint8Array = encoder.encode("base");
export const BUFFER_SEED: Uint8Array = encoder.encode("buffer");
export const DELEGATION_RECORD_SEED: Uint8Array = encoder.encode("delegation");
export const DELEGATION_METADATA_SEED: Uint8Array = encoder.encode("delegation-metadata");
export const UNDELEGATE_BUFFER_SEED: Uint8Array = encoder.encode("undelegate-buffer");
