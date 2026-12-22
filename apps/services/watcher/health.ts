import { monitorEventLoopDelay } from "node:perf_hooks";
import { createServer, type Server, type ServerResponse } from "node:http";
import { DEFAULT_MAX_LAG_MS } from "./config.js";
import { formatError, jsonLogger, type Logger } from "./logger.js";

export type HealthConnectionState = "connected" | "disconnected" | "unknown";

export interface WatcherHealthCounters {
  readonly chainReads: number;
  readonly dbWrites: number;
  readonly dbWriteErrors: number;
  readonly stealsRecorded: number;
  readonly tagsRecorded: number;
  readonly cashOutsRecovered: number;
  readonly abortedLobbiesClosed: number;
  readonly roundsFinished: number;
  readonly finishErrors: number;
}

export interface WatcherHealthSnapshot {
  readonly ok: boolean;
  readonly status: "ok" | "degraded" | "stopping";
  readonly uptimeMs: number;
  readonly lastChainReadAt: string | null;
  readonly lastWriteAt: string | null;
  readonly roomsTracked: number;
  readonly trackedRoomIds: readonly string[];
  readonly settledRoomsCount: number;
  /** Whether this watcher also finishes rounds that nobody finished. */
  readonly finisherEnabled: boolean;
  readonly lagMs: number | null;
  /**
   * 99th percentile of how late the event loop ran in the last one to two minutes. Everything in
   * the process waits that long, the faucet included. `null` until the watcher has started.
   */
  readonly eventLoopDelayP99Ms: number | null;
  readonly connections: {
    readonly l1: HealthConnectionState;
    readonly er: HealthConnectionState;
  };
  readonly counters: WatcherHealthCounters;
}

export interface WatcherMetricsOptions {
  readonly maxLagMs?: number;
  readonly now?: () => number;
}

const LOOP_DELAY_SAMPLE_MS = 100;
const LOOP_DELAY_WINDOW_MS = 60_000;

/**
 * In-memory health and metrics tracker backing `/healthz`.
 */
export class WatcherMetrics {
  private readonly startedAtMs: number;
  private readonly maxLagMs: number;
  private readonly now: () => number;

  private lastChainReadAtMs: number | null = null;
  private lastWriteAtMs: number | null = null;
  private consecutiveWriteErrors = 0;
  private stopping = false;

  private l1State: HealthConnectionState = "unknown";
  private erState: HealthConnectionState = "unknown";
  private trackedRooms = new Set<string>();
  private settledCount = 0;

  private chainReads = 0;
  private dbWrites = 0;
  private dbWriteErrors = 0;
  private stealsRecorded = 0;
  private tagsRecorded = 0;
  private cashOutsRecovered = 0;
  private abortedLobbiesClosed = 0;
  private finisherEnabled = false;
  private roundsFinished = 0;
  private finishErrors = 0;

  private loopDelay: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private loopDelayTimer: ReturnType<typeof setInterval> | null = null;
  private lastLoopDelayP99Ms = 0;

  constructor(options: WatcherMetricsOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.startedAtMs = this.now();
    this.maxLagMs = options.maxLagMs ?? DEFAULT_MAX_LAG_MS;
  }

  startEventLoopMonitor(): void {
    if (this.loopDelay) return;
    this.loopDelay = monitorEventLoopDelay({ resolution: LOOP_DELAY_SAMPLE_MS });
    this.loopDelay.enable();
    this.loopDelayTimer = setInterval(() => {
      this.lastLoopDelayP99Ms = this.readLoopDelayP99Ms();
      this.loopDelay?.reset();
    }, LOOP_DELAY_WINDOW_MS);
    this.loopDelayTimer.unref();
  }

  stopEventLoopMonitor(): void {
    if (this.loopDelayTimer) clearInterval(this.loopDelayTimer);
    this.loopDelay?.disable();
    this.loopDelay = null;
  }

  /** The histogram holds the time between two samples, so an idle loop shows the sample rate. */
  private readLoopDelayP99Ms(): number {
    if (!this.loopDelay || this.loopDelay.count === 0) return 0;
    const delayMs = this.loopDelay.percentile(99) / 1e6 - LOOP_DELAY_SAMPLE_MS;
    return Math.max(0, Math.round(delayMs * 10) / 10);
  }

  recordChainRead(): void {
    this.chainReads++;
    this.lastChainReadAtMs = this.now();
  }

  recordDbWrite(): void {
    this.dbWrites++;
    this.consecutiveWriteErrors = 0;
    this.lastWriteAtMs = this.now();
  }

  recordDbWriteError(): void {
    this.dbWriteErrors++;
    this.consecutiveWriteErrors++;
  }

  recordSteal(count = 1): void {
    this.stealsRecorded += count;
  }

  recordTag(count = 1): void {
    this.tagsRecorded += count;
  }

  recordCashOutRecovered(count = 1): void {
    this.cashOutsRecovered += count;
  }

  recordAbortedLobbyClosed(): void {
    this.abortedLobbiesClosed++;
  }

  setFinisherEnabled(enabled: boolean): void {
    this.finisherEnabled = enabled;
  }

  recordRoundFinished(): void {
    this.roundsFinished++;
  }

  recordFinishError(): void {
    this.finishErrors++;
  }

  setL1ConnectionState(state: HealthConnectionState): void {
    this.l1State = state;
  }

  setErConnectionState(state: HealthConnectionState): void {
    this.erState = state;
  }

  setTrackedRoomIds(roomIds: Iterable<bigint>): void {
    const next = new Set<string>();
    for (const id of roomIds) {
      next.add(id.toString(10));
    }
    this.trackedRooms = next;
  }

  setSettledRoomsCount(count: number): void {
    this.settledCount = count;
  }

  markStopping(): void {
    this.stopping = true;
  }

  getSnapshot(): WatcherHealthSnapshot {
    const nowMs = this.now();
    const lagMs = this.lastChainReadAtMs === null ? null : Math.max(0, nowMs - this.lastChainReadAtMs);
    // Without any read yet, the wait since the start counts. Otherwise a dead RPC would look healthy.
    const lagged = nowMs - (this.lastChainReadAtMs ?? this.startedAtMs) > this.maxLagMs;
    const writeFailing = this.consecutiveWriteErrors >= 3;

    let status: WatcherHealthSnapshot["status"] = "ok";
    if (this.stopping) {
      status = "stopping";
    } else if (lagged || writeFailing) {
      status = "degraded";
    }

    return {
      ok: status === "ok",
      status,
      uptimeMs: Math.max(0, nowMs - this.startedAtMs),
      lastChainReadAt:
        this.lastChainReadAtMs === null ? null : new Date(this.lastChainReadAtMs).toISOString(),
      lastWriteAt: this.lastWriteAtMs === null ? null : new Date(this.lastWriteAtMs).toISOString(),
      roomsTracked: this.trackedRooms.size,
      trackedRoomIds: [...this.trackedRooms].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
      settledRoomsCount: this.settledCount,
      finisherEnabled: this.finisherEnabled,
      lagMs,
      eventLoopDelayP99Ms: this.loopDelay
        ? Math.max(this.lastLoopDelayP99Ms, this.readLoopDelayP99Ms())
        : null,
      connections: {
        l1: this.l1State,
        er: this.erState,
      },
      counters: {
        chainReads: this.chainReads,
        dbWrites: this.dbWrites,
        dbWriteErrors: this.dbWriteErrors,
        stealsRecorded: this.stealsRecorded,
        tagsRecorded: this.tagsRecorded,
        cashOutsRecovered: this.cashOutsRecovered,
        abortedLobbiesClosed: this.abortedLobbiesClosed,
        roundsFinished: this.roundsFinished,
        finishErrors: this.finishErrors,
      },
    };
  }
}

export interface HealthServerOptions {
  readonly metrics: WatcherMetrics;
  readonly logger?: Logger;
  readonly requestTimeoutMs?: number;
  readonly headersTimeoutMs?: number;
  readonly keepAliveTimeoutMs?: number;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(body));
}

/**
 * Lightweight HTTP server exposing `GET /healthz` for liveness/readiness probes.
 */
export function createHealthServer(options: HealthServerOptions): Server {
  const logger = options.logger ?? jsonLogger;

  const server = createServer((req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/healthz") {
        if (method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
          return;
        }
        const snap = options.metrics.getSnapshot();
        sendJson(res, snap.ok ? 200 : 503, snap);
        return;
      }
      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      logger.error({
        event: "watcher_health_http_error",
        error: formatError(err),
      });
      if (!res.headersSent) {
        sendJson(res, 503, { error: "unavailable" });
      } else {
        res.end();
      }
    }
  });

  server.requestTimeout = options.requestTimeoutMs ?? 5_000;
  server.headersTimeout = options.headersTimeoutMs ?? 5_000;
  server.keepAliveTimeout = options.keepAliveTimeoutMs ?? 5_000;

  return server;
}
