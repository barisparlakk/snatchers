import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { jsonLogger, type Logger } from "./alerts.js";
import type { ClientIpSource } from "./config.js";
import type { FaucetService } from "./service.js";

export const MAX_BODY_BYTES = 4_096;
export const DEFAULT_SERVER_REQUEST_TIMEOUT_MS = 10_000;
export const DEFAULT_SERVER_HEADERS_TIMEOUT_MS = 5_000;
export const DEFAULT_SERVER_KEEP_ALIVE_TIMEOUT_MS = 5_000;
export const DEFAULT_SERVER_MAX_CONNECTIONS = 128;

export interface FaucetHttpOptions {
  service: FaucetService;
  corsOrigins: readonly string[];
  clientIpSource: ClientIpSource;
  logger?: Logger;
  requestTimeoutMs?: number;
  headersTimeoutMs?: number;
  keepAliveTimeoutMs?: number;
  maxConnections?: number;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body exceeds maximum size");
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers["content-length"];
    if (typeof contentLengthHeader === "string" && /^\d+$/.test(contentLengthHeader.trim())) {
      const declaredLength = Number(contentLengthHeader.trim());
      if (declaredLength > MAX_BODY_BYTES) {
        req.pause();
        reject(new PayloadTooLargeError());
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.pause();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    };

    const onError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

function readHeaderString(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value) && value.length > 0) {
    const joined = value.join(",").trim();
    return joined.length > 0 ? joined : null;
  }
  return null;
}

/**
 * Extracts the client IP strictly from the configured trust source, ignoring all
 * other forwarding headers so callers cannot spoof alternate proxy headers.
 */
export function extractClientIp(req: IncomingMessage, source: ClientIpSource): string {
  const socketIp = req.socket.remoteAddress ?? "unknown";

  switch (source.kind) {
    case "socket":
      return socketIp;
    case "cf-connecting-ip":
      return readHeaderString(req, "cf-connecting-ip") ?? socketIp;
    case "fly-client-ip":
      return readHeaderString(req, "fly-client-ip") ?? socketIp;
    case "xff": {
      const forwarded = readHeaderString(req, "x-forwarded-for");
      if (!forwarded) {
        return socketIp;
      }
      const entries = forwarded
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      const targetIndex = entries.length - source.hopsFromRight;
      if (targetIndex < 0) {
        return socketIp;
      }
      return entries[targetIndex] ?? socketIp;
    }
  }
}

function isOriginAllowed(origin: string, corsOrigins: readonly string[]): boolean {
  return corsOrigins.includes("*") || corsOrigins.includes(origin);
}

function isJsonContentType(header: string | undefined): boolean {
  if (!header) {
    return false;
  }
  const mediaType = header.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  corsOrigins: readonly string[],
): void {
  const originHeader = req.headers.origin;
  const allowWildcard = corsOrigins.includes("*");

  if (allowWildcard) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else if (typeof originHeader === "string" && corsOrigins.includes(originHeader)) {
    res.setHeader("Access-Control-Allow-Origin", originHeader);
    res.setHeader("Vary", "Origin");
  }

  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Retry-After");
  res.setHeader("Access-Control-Max-Age", "600");
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      res.setHeader(key, value);
    }
  }
  res.end(payload);
}

export function createFaucetServer(options: FaucetHttpOptions): Server {
  const logger = options.logger ?? jsonLogger;

  const server = createServer(async (req, res) => {
    try {
      applyCorsHeaders(req, res, options.corsOrigins);

      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;

      if (method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }

      if (pathname === "/health") {
        if (method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, OPTIONS" });
          return;
        }
        const health = await options.service.getHealth();
        sendJson(res, health.status, health.body);
        return;
      }

      if (pathname === "/faucet") {
        if (method !== "POST") {
          sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST, OPTIONS" });
          return;
        }

        const originHeader = req.headers.origin;
        if (
          typeof originHeader === "string" &&
          originHeader.trim().length > 0 &&
          !isOriginAllowed(originHeader, options.corsOrigins)
        ) {
          sendJson(res, 403, { error: "forbidden_origin" });
          return;
        }

        if (!isJsonContentType(req.headers["content-type"])) {
          sendJson(res, 415, { error: "unsupported_media_type" });
          return;
        }

        let parsedBody: unknown;
        try {
          parsedBody = await readJsonBody(req);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { error: "payload_too_large" }, { Connection: "close" });
            return;
          }
          sendJson(res, 400, { error: "invalid_pubkey" });
          return;
        }

        const pubkey =
          parsedBody !== null &&
          typeof parsedBody === "object" &&
          !Array.isArray(parsedBody) &&
          "pubkey" in parsedBody
            ? (parsedBody as { pubkey?: unknown }).pubkey
            : undefined;

        const clientIp = extractClientIp(req, options.clientIpSource);
        const result = await options.service.requestFaucet({ pubkey, clientIp });

        if (result.status === 429) {
          sendJson(res, 429, result.body, { "Retry-After": String(result.retryAfterSec) });
          return;
        }

        sendJson(res, result.status, result.body);
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      logger.error({
        event: "faucet_http_unhandled_error",
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        sendJson(res, 503, { error: "unavailable" });
      } else {
        res.end();
      }
    }
  });

  server.requestTimeout = options.requestTimeoutMs ?? DEFAULT_SERVER_REQUEST_TIMEOUT_MS;
  server.headersTimeout = options.headersTimeoutMs ?? DEFAULT_SERVER_HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = options.keepAliveTimeoutMs ?? DEFAULT_SERVER_KEEP_ALIVE_TIMEOUT_MS;
  server.maxConnections = options.maxConnections ?? DEFAULT_SERVER_MAX_CONNECTIONS;

  return server;
}
