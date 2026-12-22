import type { ConnectionManager } from "sdk";

/** At most this long does one call wait for the faucet, so a rush of players cannot stop them. */
const MAX_YIELD_MS = 500;
const YIELD_CHECK_MS = 50;

export interface BackgroundCallsOptions {
  /** Shortest time between the starts of two calls. */
  readonly spacingMs: number;
  /** True while something more important needs the CPU, for example a payout of the faucet. */
  readonly isBusy?: () => boolean;
}

/**
 * Spreads out chain calls that can wait. Settling a room after a restart takes a hundred of them,
 * and all at once they would block the faucet, which shares the process and 0.15 of a CPU.
 */
export class BackgroundCalls {
  private readonly options: BackgroundCallsOptions;
  private turn: Promise<void> = Promise.resolve();
  private lastStartMs = 0;
  private released = false;

  constructor(options: BackgroundCallsOptions) {
    this.options = options;
  }

  /** The same connections, but each call waits for its turn first. */
  wrap(connections: ConnectionManager): ConnectionManager {
    const paced: Pick<ConnectionManager, "withL1Fallback" | "withErFallback"> = {
      withL1Fallback: (fn) => this.nextTurn().then(() => connections.withL1Fallback(fn)),
      withErFallback: (fn) => this.nextTurn().then(() => connections.withErFallback(fn)),
    };
    return Object.assign(Object.create(connections) as ConnectionManager, paced);
  }

  /** Ends all waiting, so a shutdown does not have to sit through the queue. */
  release(): void {
    this.released = true;
  }

  private nextTurn(): Promise<void> {
    if (this.options.spacingMs <= 0) return Promise.resolve();
    this.turn = this.turn.then(async () => {
      const spacingLeftMs = this.lastStartMs + this.options.spacingMs - Date.now();
      if (spacingLeftMs > 0) await this.sleep(spacingLeftMs);
      for (let waitedMs = 0; waitedMs < MAX_YIELD_MS; waitedMs += YIELD_CHECK_MS) {
        if (this.released || !this.options.isBusy?.()) break;
        await this.sleep(YIELD_CHECK_MS);
      }
      this.lastStartMs = Date.now();
    });
    return this.turn;
  }

  private async sleep(ms: number): Promise<void> {
    if (!this.released) await new Promise((resolve) => setTimeout(resolve, ms));
  }
}
