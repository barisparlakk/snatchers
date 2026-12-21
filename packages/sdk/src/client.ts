import type { Commitment, PublicKey, Signer, TransactionInstruction } from "@solana/web3.js";
import {
  fetchBase,
  fetchBaseByIndex,
  fetchConfig,
  fetchPlayerState,
  fetchPlayerStateByAuthority,
  fetchRoom,
  type BaseAccount,
  type ConfigAccount,
  type PlayerStateAccount,
  type RoomAccount,
} from "./accounts.js";
import { SNATCHERS_PROGRAM_ID } from "./constants.js";
import { ConnectionManager, type ConnectionManagerConfig } from "./connections.js";
import { MoveSender, type MoveSenderOptions } from "./moveSender.js";
import { findBasePda, resolveRoomAddress, type U64Input } from "./pda.js";
import { MoveSequenceTracker, sendAndConfirm, sendMove, type SendMoveResult } from "./sender.js";
import {
  abortRoom,
  settleRound,
  type SettleRoundParams,
  type SettleRoundResult,
} from "./settlement.js";
import type { TransactionSigner } from "./signer.js";
import {
  fetchRoomSnapshot,
  subscribeRoom,
  type RoomSnapshot,
  type RoomSubscription,
  type SubscribeRoomOptions,
} from "./subscribe.js";

export interface SnatchersClientConfig extends ConnectionManagerConfig {
  connections?: ConnectionManager;
  programId?: PublicKey;
  sequenceTracker?: MoveSequenceTracker;
}

export interface ClientSendOptions {
  additionalSigners?: readonly Signer[];
  commitment?: Commitment;
  skipPreflight?: boolean;
  maxRetries?: number;
}

export interface ClientSendMoveParams {
  room: U64Input | PublicKey;
  x: number;
  y: number;
  player?: PublicKey;
  playerAuthority?: PublicKey;
  sessionToken?: PublicKey | null;
  rivalBase?: PublicKey | null;
  clientSequence?: U64Input;
  recentBlockhash?: string;
  commitment?: Commitment;
  maxRetries?: number;
}

/**
 * Convenience client combining a `ConnectionManager`, per-player `MoveSequenceTracker`,
 * account fetchers, room subscriptions, senders, and settlement helpers.
 */
export class SnatchersClient {
  readonly connections: ConnectionManager;
  readonly programId: PublicKey;
  readonly moveSequences: MoveSequenceTracker;

  constructor(config: SnatchersClientConfig = {}) {
    this.connections = config.connections ?? new ConnectionManager(config);
    this.programId = config.programId ?? SNATCHERS_PROGRAM_ID;
    this.moveSequences = config.sequenceTracker ?? new MoveSequenceTracker();
  }

  fetchConfig(commitment?: Commitment): Promise<ConfigAccount | null> {
    return this.connections.withL1Fallback((conn) =>
      fetchConfig(conn, {
        commitment: commitment ?? this.connections.commitment,
        programId: this.programId,
      }),
    );
  }

  fetchRoom(
    roomIdOrAddress: U64Input | PublicKey,
    layer: "l1" | "er" = "er",
    commitment?: Commitment,
  ): Promise<RoomAccount | null> {
    const opts = {
      commitment: commitment ?? this.connections.commitment,
      programId: this.programId,
    };
    return layer === "er"
      ? this.connections.withErFallback((conn) => fetchRoom(conn, roomIdOrAddress, opts))
      : this.connections.withL1Fallback((conn) => fetchRoom(conn, roomIdOrAddress, opts));
  }

  fetchPlayerState(
    playerAddress: PublicKey,
    layer: "l1" | "er" = "er",
    commitment?: Commitment,
  ): Promise<PlayerStateAccount | null> {
    const opts = { commitment: commitment ?? this.connections.commitment };
    return layer === "er"
      ? this.connections.withErFallback((conn) => fetchPlayerState(conn, playerAddress, opts))
      : this.connections.withL1Fallback((conn) => fetchPlayerState(conn, playerAddress, opts));
  }

  fetchPlayerStateByAuthority(
    roomIdOrAddress: U64Input | PublicKey,
    authority: PublicKey,
    layer: "l1" | "er" = "er",
    commitment?: Commitment,
  ): Promise<PlayerStateAccount | null> {
    const opts = {
      commitment: commitment ?? this.connections.commitment,
      programId: this.programId,
    };
    return layer === "er"
      ? this.connections.withErFallback((conn) =>
          fetchPlayerStateByAuthority(conn, roomIdOrAddress, authority, opts),
        )
      : this.connections.withL1Fallback((conn) =>
          fetchPlayerStateByAuthority(conn, roomIdOrAddress, authority, opts),
        );
  }

  fetchBase(
    baseAddress: PublicKey,
    layer: "l1" | "er" = "er",
    commitment?: Commitment,
  ): Promise<BaseAccount | null> {
    const opts = { commitment: commitment ?? this.connections.commitment };
    return layer === "er"
      ? this.connections.withErFallback((conn) => fetchBase(conn, baseAddress, opts))
      : this.connections.withL1Fallback((conn) => fetchBase(conn, baseAddress, opts));
  }

  fetchBaseByIndex(
    roomIdOrAddress: U64Input | PublicKey,
    baseIdx: number,
    layer: "l1" | "er" = "er",
    commitment?: Commitment,
  ): Promise<BaseAccount | null> {
    const opts = {
      commitment: commitment ?? this.connections.commitment,
      programId: this.programId,
    };
    return layer === "er"
      ? this.connections.withErFallback((conn) =>
          fetchBaseByIndex(conn, roomIdOrAddress, baseIdx, opts),
        )
      : this.connections.withL1Fallback((conn) =>
          fetchBaseByIndex(conn, roomIdOrAddress, baseIdx, opts),
        );
  }

  fetchRoomSnapshot(
    roomIdOrAddress: U64Input | PublicKey,
    layer: "l1" | "er" = "er",
    commitment?: Commitment,
  ): Promise<RoomSnapshot> {
    const opts = {
      commitment: commitment ?? this.connections.commitment,
      programId: this.programId,
    };
    return layer === "er"
      ? this.connections.withErFallback((conn) => fetchRoomSnapshot(conn, roomIdOrAddress, opts))
      : this.connections.withL1Fallback((conn) => fetchRoomSnapshot(conn, roomIdOrAddress, opts));
  }

  subscribeRoom(
    roomIdOrAddress: U64Input | PublicKey,
    cb: (snapshot: RoomSnapshot) => void,
    options: Omit<SubscribeRoomOptions, "connections"> = {},
  ): RoomSubscription {
    return subscribeRoom(roomIdOrAddress, cb, {
      ...options,
      connections: this.connections,
      programId: options.programId ?? this.programId,
    });
  }

  sendMove(signer: TransactionSigner, params: ClientSendMoveParams): Promise<SendMoveResult> {
    return sendMove({
      ...params,
      connections: this.connections,
      signer,
      sequenceTracker: this.moveSequences,
      programId: this.programId,
    });
  }

  /**
   * Creates the sender for one player's movement in a round. Push the local position every frame.
   * `start` is the player's confirmed position; `ownBaseIdx` is their seat.
   */
  createMoveSender(
    signer: TransactionSigner,
    params: Omit<ClientSendMoveParams, "x" | "y" | "rivalBase" | "clientSequence"> &
      Omit<MoveSenderOptions, "send">,
  ): MoveSender {
    const room = resolveRoomAddress(params.room, this.programId);
    return new MoveSender({
      ...params,
      send: (to, rivalIdx) =>
        this.sendMove(signer, {
          room,
          player: params.player,
          playerAuthority: params.playerAuthority,
          sessionToken: params.sessionToken,
          x: to.x,
          y: to.y,
          rivalBase: rivalIdx === null ? null : findBasePda(room, rivalIdx, this.programId)[0],
        }),
    });
  }

  sendAndConfirmL1(
    signer: TransactionSigner,
    instructions: TransactionInstruction | readonly TransactionInstruction[],
    options: ClientSendOptions = {},
  ): Promise<string> {
    return sendAndConfirm({
      connections: this.connections,
      layer: "l1",
      signer,
      instructions,
      ...options,
    });
  }

  sendAndConfirmEr(
    signer: TransactionSigner,
    instructions: TransactionInstruction | readonly TransactionInstruction[],
    options: ClientSendOptions = {},
  ): Promise<string> {
    return sendAndConfirm({
      connections: this.connections,
      layer: "er",
      signer,
      instructions,
      ...options,
    });
  }

  settleRound(
    signer: TransactionSigner,
    room: U64Input | PublicKey,
    options: Omit<SettleRoundParams, "connections" | "signer" | "room"> = {},
  ): Promise<SettleRoundResult> {
    return settleRound({
      ...options,
      connections: this.connections,
      signer,
      room,
      programId: options.programId ?? this.programId,
    });
  }

  abortRoom(
    signer: TransactionSigner,
    room: U64Input | PublicKey,
    options: Omit<SettleRoundParams, "connections" | "signer" | "room"> = {},
  ): Promise<SettleRoundResult> {
    return abortRoom({
      ...options,
      connections: this.connections,
      signer,
      room,
      programId: options.programId ?? this.programId,
    });
  }
}

export function createSnatchersClient(config?: SnatchersClientConfig): SnatchersClient {
  return new SnatchersClient(config);
}
