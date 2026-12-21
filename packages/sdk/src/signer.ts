import { Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";

/**
 * Generic transaction signer interface accepted by every SDK sender.
 * Compatible with wallet adapters, Anchor `Wallet`, keypair signers, and
 * future session-key signers.
 */
export interface TransactionSigner {
  readonly publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions?<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

/**
 * Wraps a `@solana/web3.js` `Keypair` as a `TransactionSigner`.
 */
export function createKeypairSigner(keypair: Keypair): TransactionSigner {
  return {
    publicKey: keypair.publicKey,
    async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
      if (tx instanceof VersionedTransaction) {
        tx.sign([keypair]);
      } else {
        tx.partialSign(keypair);
      }
      return tx;
    },
    async signAllTransactions<T extends Transaction | VersionedTransaction>(
      txs: T[],
    ): Promise<T[]> {
      for (const tx of txs) {
        if (tx instanceof VersionedTransaction) {
          tx.sign([keypair]);
        } else {
          tx.partialSign(keypair);
        }
      }
      return txs;
    },
  };
}
