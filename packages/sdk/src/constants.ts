import { PublicKey } from "@solana/web3.js";
import { SNATCHERS_IDL } from "./idl/index.js";

const encoder = new TextEncoder();

export const SNATCHERS_PROGRAM_ID = new PublicKey(SNATCHERS_IDL.address);
export const DELEGATION_PROGRAM_ID = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
export const MAGIC_PROGRAM_ID = new PublicKey("Magic11111111111111111111111111111111111111");
export const MAGIC_CONTEXT_ID = new PublicKey("MagicContext1111111111111111111111111111111");
/** Rent vault of the ephemeral accounts MagicBlock programs create on the ER. */
export const MAGIC_VAULT_ID = new PublicKey("MagicVau1t999999999999999999999999999999999");
/** Hydra on the ER: runs the scheduled `crank_tick`. */
export const HYDRA_EPHEMERAL_PROGRAM_ID = new PublicKey(
  "eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf",
);
export const VRF_PROGRAM_ID = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
/** Fee-exempt VRF queue for requests made on the ER. */
export const VRF_EPHEMERAL_QUEUE_ID = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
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
export const BOT_AUTHORITY_SEED: Uint8Array = encoder.encode("bot_authority");
export const COLLECTION_SEED: Uint8Array = encoder.encode("collection");
export const COLLECTION_AUTHORITY_SEED: Uint8Array = encoder.encode("collection_authority");
export const CREATURE_ASSET_SEED: Uint8Array = encoder.encode("creature");
export const VRF_IDENTITY_SEED: Uint8Array = encoder.encode("identity");
export const HYDRA_CRANK_SEED: Uint8Array = encoder.encode("crank");
export const BUFFER_SEED: Uint8Array = encoder.encode("buffer");
export const DELEGATION_RECORD_SEED: Uint8Array = encoder.encode("delegation");
export const DELEGATION_METADATA_SEED: Uint8Array = encoder.encode("delegation-metadata");
export const UNDELEGATE_BUFFER_SEED: Uint8Array = encoder.encode("undelegate-buffer");

/**
 * Steals per base that the rollup commits to L1 right away (`MAX_SPONSORED_COMMITS` in the
 * program). Later ones reach L1 when the round settles.
 */
export const MAX_SPONSORED_COMMITS = 10;
