import type { TransactionSigner } from "sdk";
import { createChainSource, type CreatureSource } from "../../lib/assets/source";
import type { ChainConfig } from "../../lib/wallet/cluster";

export interface CreatureSession {
  readonly source: CreatureSource;
  /** Set only on sample pages, where it stands in for the real wallet. */
  readonly sampleSigner: TransactionSigner | null;
}

/** Opens the real chain source, or the fixtures when the page was asked for sample data. */
export async function openSession(
  config: ChainConfig | null,
  sample: boolean,
): Promise<CreatureSession | null> {
  if (sample) {
    const { createSampleSession } = await import("./sampleSource");
    const { source, signer } = createSampleSession();
    return { source, sampleSigner: signer };
  }
  return config ? { source: createChainSource(config), sampleSigner: null } : null;
}
