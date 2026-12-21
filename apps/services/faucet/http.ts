import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { jsonLogger, type Logger } from "./alerts.js";
import type { FaucetService } from "./service.js";

const MAX_BODY_BYTES = 4_096;

export interface FaucetHttpOptions {
  service: FaucetService;
  corsOrigins: readonly string[];
  trustProxy: boolean;
  logger?: Logger;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body exceeds maximum size");
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        req.destroy();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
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
    });

    req.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
  });
}

function extractClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const cfIp = req.headers["cf-connecting-ip"];
    if (typeof cfIp === "string" && cfIp.trim().length > 0) {
      return cfIp.trim();
    }

    const flyIp = req.headers["fly-client-ip"];
    if (typeof flyIp === "string" && flyIp.trim().length > 0) {
      return flyIp.trim();
    }

    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim().length > 0) {
      const first = forwarded.split(",")[0]?.trim();
      if (first) {
        return first;
      }
    }
  }

  return req.socket.remoteAddress ?? "unknown";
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

  return createServer(async (req, res) => {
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

        let parsedBody: unknown;
        try {
          parsedBody = await readJsonBody(req);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            sendJson(res, 413, { error: "payload_too_large" });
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

        const clientIp = extractClientIp(req, options.trustProxy);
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
}
