import { Connection, type Commitment, type ConnectionConfig } from "@solana/web3.js";
import { DEFAULT_ER_RPC_URL, DEFAULT_ER_WS_URL, DEFAULT_L1_RPC_URL } from "./constants.js";
import { parseSnatchersError } from "./errors.js";

export interface ErEndpoint {
  readonly rpcUrl: string;
  readonly wsUrl: string;
}

export interface ErEndpointInput {
  rpcUrl: string;
  wsUrl?: string;
}

export interface ConnectionManagerConfig {
  /** Single L1 RPC URL shorthand (ignored if `l1Endpoints` is provided). */
  l1RpcUrl?: string;
  /** Optional L1 WebSocket URL for the primary L1 endpoint. */
  l1WsUrl?: string;
  /** Ordered L1 RPC fallback list (first entry is primary). */
  l1Endpoints?: readonly string[];
  /** Single ER RPC URL shorthand (ignored if `erEndpoints` is provided). */
  erRpcUrl?: string;
  /** Single ER WebSocket URL shorthand (ignored if `erEndpoints` is provided). */
  erWsUrl?: string;
  /** Ordered ER RPC + WebSocket fallback list (first entry is primary). */
  erEndpoints?: readonly ErEndpointInput[];
  /** Default commitment level for both L1 and ER connections. Defaults to `"confirmed"`. */
  commitment?: Commitment;
  /** Optional factory override for creating `Connection` instances (useful in tests). */
  createConnection?: (endpoint: string, config: ConnectionConfig) => Connection;
}

/**
 * Derives a `ws://` or `wss://` URL from an `http://` or `https://` RPC URL.
 */
export function deriveWsUrl(httpUrl: string): string {
  if (httpUrl.startsWith("https://")) {
    return `wss://${httpUrl.slice("https://".length)}`;
  }
  if (httpUrl.startsWith("http://")) {
    return `ws://${httpUrl.slice("http://".length)}`;
  }
  return httpUrl;
}

const NON_RETRIABLE_PATTERNS = [
  /custom program error/i,
  /AnchorError/i,
  /InstructionError/i,
  /Transaction simulation failed/i,
  /insufficient funds/i,
  /Signature verification failed/i,
  /Blockhash not found/i,
];

/**
 * Heuristic check for whether an error looks like a transport / RPC node failure
 * that warrants trying the next endpoint in the fallback list.
 * Program errors and deterministic transaction rejections are never retried across RPCs.
 */
export function isRetriableRpcError(err: unknown): boolean {
  if (parseSnatchersError(err) !== null) {
    return false;
  }

  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && "message" in err && typeof err.message === "string"
          ? err.message
          : "";

  for (const pattern of NON_RETRIABLE_PATTERNS) {
    if (pattern.test(message)) {
      return false;
    }
  }

  return true;
}

/**
 * Closes the socket behind `connection` with an error code. web3.js then forgets its subscriptions
 * and stops by itself once nothing listens. Its own `close()` would keep waiting for the old server.
 */
function dropSocket(connection: Connection): void {
  const client = (
    connection as unknown as {
      _rpcWebSocket?: { socket?: { close?: (code: number) => void } };
    }
  )._rpcWebSocket;
  try {
    client?.socket?.close?.(4000);
  } catch {
    // It never opened, or it is closed already.
  }
}

/**
 * Manages Solana L1 and MagicBlock Ephemeral Rollup (ER) RPC + WebSocket
 * connections with ordered RPC fallback lists.
 */
export class ConnectionManager {
  readonly commitment: Commitment;

  private readonly l1Endpoints: readonly string[];
  private readonly erEndpoints: readonly ErEndpoint[];
  private readonly l1Connections: Connection[];
  private readonly erConnections: Connection[];
  private activeL1Index = 0;
  private activeErIndex = 0;
  private readonly erChangeListeners = new Set<(connection: Connection) => void>();
  private readonly createErConnection: (endpoint: ErEndpoint) => Connection;

  constructor(config: ConnectionManagerConfig = {}) {
    this.commitment = config.commitment ?? "confirmed";
    const factory =
      config.createConnection ??
      ((endpoint: string, connConfig: ConnectionConfig) => new Connection(endpoint, connConfig));

    const l1List =
      config.l1Endpoints && config.l1Endpoints.length > 0
        ? [...config.l1Endpoints]
        : [config.l1RpcUrl ?? DEFAULT_L1_RPC_URL];

    const erList: ErEndpoint[] =
      config.erEndpoints && config.erEndpoints.length > 0
        ? config.erEndpoints.map((entry) => ({
            rpcUrl: entry.rpcUrl,
            wsUrl: entry.wsUrl ?? deriveWsUrl(entry.rpcUrl),
          }))
        : [
            {
              rpcUrl: config.erRpcUrl ?? DEFAULT_ER_RPC_URL,
              wsUrl:
                config.erWsUrl ??
                (config.erRpcUrl ? deriveWsUrl(config.erRpcUrl) : DEFAULT_ER_WS_URL),
            },
          ];

    this.l1Endpoints = Object.freeze(l1List);
    this.erEndpoints = Object.freeze(erList);

    this.l1Connections = this.l1Endpoints.map((rpcUrl, index) => {
      const connConfig: ConnectionConfig = {
        commitment: this.commitment,
        wsEndpoint: index === 0 && config.l1WsUrl ? config.l1WsUrl : undefined,
      };
      return factory(rpcUrl, connConfig);
    });

    this.createErConnection = (entry) =>
      factory(entry.rpcUrl, { commitment: this.commitment, wsEndpoint: entry.wsUrl });
    this.erConnections = this.erEndpoints.map(this.createErConnection);
  }

  /** Current active Solana L1 connection. */
  get l1(): Connection {
    return this.l1Connections[this.activeL1Index]!;
  }

  /** Current active MagicBlock ER connection (configured with the ER WebSocket URL). */
  get er(): Connection {
    return this.erConnections[this.activeErIndex]!;
  }

  getL1Endpoints(): readonly string[] {
    return this.l1Endpoints;
  }

  getErEndpoints(): readonly ErEndpoint[] {
    return this.erEndpoints;
  }

  getActiveL1Endpoint(): string {
    return this.l1Endpoints[this.activeL1Index]!;
  }

  getActiveErEndpoint(): ErEndpoint {
    return this.erEndpoints[this.activeErIndex]!;
  }

  /** Rotates the active L1 endpoint to the next entry in the ordered fallback list. */
  rotateL1(): Connection {
    this.activeL1Index = (this.activeL1Index + 1) % this.l1Connections.length;
    return this.l1;
  }

  /** Rotates the active ER endpoint to the next entry in the ordered fallback list. */
  rotateEr(): Connection {
    this.setActiveEr((this.activeErIndex + 1) % this.erConnections.length);
    return this.er;
  }

  /**
   * Replaces the active ER connection with a new one to the same endpoint, and moves subscriptions
   * to it. For a WebSocket that died without a close event, for example when a phone switches from
   * Wi-Fi to mobile data.
   */
  reconnectEr(): Connection {
    const previous = this.er;
    this.erConnections[this.activeErIndex] = this.createErConnection(this.getActiveErEndpoint());
    for (const listener of [...this.erChangeListeners]) listener(this.er);
    dropSocket(previous);
    return this.er;
  }

  /**
   * Executes an operation against L1, trying each configured endpoint in order
   * on retriable RPC/network errors. Promotes the first healthy endpoint to active.
   */
  async withL1Fallback<T>(
    fn: (connection: Connection, endpoint: string) => Promise<T>,
  ): Promise<T> {
    return this.runWithFallback(
      this.l1Connections,
      this.l1Endpoints,
      this.activeL1Index,
      (nextIndex) => {
        this.activeL1Index = nextIndex;
      },
      fn,
    );
  }

  /**
   * Executes an operation against ER, trying each configured endpoint in order
   * on retriable RPC/network errors. Promotes the first healthy endpoint to active.
   */
  async withErFallback<T>(
    fn: (connection: Connection, endpoint: ErEndpoint) => Promise<T>,
  ): Promise<T> {
    return this.runWithFallback(
      this.erConnections,
      this.erEndpoints,
      this.activeErIndex,
      (nextIndex) => this.setActiveEr(nextIndex),
      fn,
    );
  }

  /**
   * Calls `listener` whenever another ER endpoint becomes active. WebSocket subscriptions stay on
   * the endpoint they were opened on, so `subscribeRoom` uses this to move them.
   */
  onErChange(listener: (connection: Connection) => void): () => void {
    this.erChangeListeners.add(listener);
    return () => this.erChangeListeners.delete(listener);
  }

  private setActiveEr(index: number): void {
    if (index === this.activeErIndex) return;
    this.activeErIndex = index;
    for (const listener of [...this.erChangeListeners]) listener(this.er);
  }

  private async runWithFallback<T, E>(
    connections: readonly Connection[],
    endpoints: readonly E[],
    startIndex: number,
    setActiveIndex: (index: number) => void,
    fn: (connection: Connection, endpoint: E) => Promise<T>,
  ): Promise<T> {
    const count = connections.length;
    let lastError: unknown;

    for (let offset = 0; offset < count; offset++) {
      const idx = (startIndex + offset) % count;
      const connection = connections[idx]!;
      const endpoint = endpoints[idx]!;
      try {
        const result = await fn(connection, endpoint);
        setActiveIndex(idx);
        return result;
      } catch (err) {
        lastError = err;
        if (!isRetriableRpcError(err) || offset === count - 1) {
          throw err;
        }
      }
    }

    throw lastError;
  }
}
