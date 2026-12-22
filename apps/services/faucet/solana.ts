import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type Blockhash,
  type Commitment,
} from "@solana/web3.js";
import { DEFAULT_RPC_TIMEOUT_MS } from "./config.js";
import { encodeBase58 } from "./crypto.js";
import { createTimeoutFetch } from "./store.js";

const REBROADCAST_MS = 2_000;

export interface PreparedTransfer {
  signature: string;
  rawTransaction: Uint8Array;
  blockhash: string;
  lastValidBlockHeight: number | bigint;
}

export type OnchainSignatureState = "confirmed" | "failed" | "unknown";

export interface SolanaTransferClient {
  readonly treasuryPubkey: string;
  getTreasuryBalanceLamports(): Promise<number>;
  prepareTransfer(recipientPubkey: string, amountLamports: number): Promise<PreparedTransfer>;
  sendSignedTransfer(prepared: PreparedTransfer): Promise<string>;
  getSignatureStatus(signature: string): Promise<OnchainSignatureState>;
}

export class Web3SolanaTransferClient implements SolanaTransferClient {
  readonly treasuryPubkey: string;
  private readonly connection: Connection;
  private readonly treasury: Keypair;
  private readonly commitment: Commitment;
  private readonly rpcTimeoutMs: number;

  constructor(
    rpcUrl: string,
    treasury: Keypair,
    options: { commitment?: Commitment; rpcTimeoutMs?: number } = {},
  ) {
    this.commitment = options.commitment ?? "confirmed";
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.connection = new Connection(rpcUrl, {
      commitment: this.commitment,
      fetch: createTimeoutFetch(this.rpcTimeoutMs),
      confirmTransactionInitialTimeout: this.rpcTimeoutMs,
    });
    this.treasury = treasury;
    this.treasuryPubkey = treasury.publicKey.toBase58();
  }

  async getTreasuryBalanceLamports(): Promise<number> {
    const balance = await this.connection.getBalance(this.treasury.publicKey, this.commitment);
    return Number(balance);
  }

  async prepareTransfer(
    recipientPubkey: string,
    amountLamports: number,
  ): Promise<PreparedTransfer> {
    const toPubkey = new PublicKey(recipientPubkey);
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash(
      this.commitment,
    );

    const tx = new Transaction({
      feePayer: this.treasury.publicKey,
      blockhash,
      lastValidBlockHeight,
    }).add(
      SystemProgram.transfer({
        fromPubkey: this.treasury.publicKey,
        toPubkey,
        lamports: amountLamports,
      }),
    );

    await tx.sign(this.treasury);
    const signatureBytes = tx.signature;
    if (!signatureBytes) {
      throw new Error("Signed transfer transaction is missing fee-payer signature");
    }

    return {
      signature: encodeBase58(signatureBytes),
      rawTransaction: await tx.serialize(),
      blockhash,
      lastValidBlockHeight,
    };
  }

  async sendSignedTransfer(prepared: PreparedTransfer): Promise<string> {
    const sentSignature = await this.connection.sendRawTransaction(prepared.rawTransaction, {
      preflightCommitment: this.commitment,
    });

    // Devnet drops some transactions. The same signed bytes can't pay twice.
    const rebroadcast = setInterval(() => {
      this.connection
        .sendRawTransaction(prepared.rawTransaction, { skipPreflight: true, maxRetries: 0n })
        .catch(() => undefined);
    }, REBROADCAST_MS);
    const confirmation = await this.connection
      .confirmTransaction(
        {
          signature: sentSignature,
          blockhash: prepared.blockhash as Blockhash,
          lastValidBlockHeight: prepared.lastValidBlockHeight,
          abortSignal: AbortSignal.timeout(this.rpcTimeoutMs),
        },
        this.commitment,
      )
      .finally(() => clearInterval(rebroadcast));

    if (confirmation.value.err !== null) {
      throw new Error(
        `Transfer transaction failed onchain: ${JSON.stringify(confirmation.value.err)}`,
      );
    }

    return sentSignature;
  }

  async getSignatureStatus(signature: string): Promise<OnchainSignatureState> {
    const response = await this.connection.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    const status = response.value[0];
    if (!status) {
      return "unknown";
    }
    if (status.err !== null) {
      return "failed";
    }
    if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") {
      return "confirmed";
    }
    return "unknown";
  }
}
