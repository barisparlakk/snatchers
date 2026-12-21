import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  type Commitment,
} from "@solana/web3.js";

export interface SolanaTransferClient {
  readonly treasuryPubkey: string;
  getTreasuryBalanceLamports(): Promise<number>;
  transferLamports(recipientPubkey: string, amountLamports: number): Promise<string>;
}

export class Web3SolanaTransferClient implements SolanaTransferClient {
  readonly treasuryPubkey: string;
  private readonly connection: Connection;
  private readonly treasury: Keypair;
  private readonly commitment: Commitment;

  constructor(rpcUrl: string, treasury: Keypair, commitment: Commitment = "confirmed") {
    this.connection = new Connection(rpcUrl, commitment);
    this.treasury = treasury;
    this.treasuryPubkey = treasury.publicKey.toBase58();
    this.commitment = commitment;
  }

  async getTreasuryBalanceLamports(): Promise<number> {
    const balance = await this.connection.getBalance(this.treasury.publicKey, this.commitment);
    return Number(balance);
  }

  async transferLamports(recipientPubkey: string, amountLamports: number): Promise<string> {
    const toPubkey = new PublicKey(recipientPubkey);
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: this.treasury.publicKey,
        toPubkey,
        lamports: amountLamports,
      }),
    );

    return sendAndConfirmTransaction(this.connection, tx, [this.treasury], {
      commitment: this.commitment,
      preflightCommitment: this.commitment,
    });
  }
}
