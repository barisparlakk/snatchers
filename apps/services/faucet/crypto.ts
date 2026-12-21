import { createHmac } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

/**
 * Normalizes a raw IP address (unwrapping IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1)
 * before hashing so identical clients hash consistently.
 */
export function normalizeIp(rawIp: string): string {
  const trimmed = rawIp.trim().toLowerCase();
  if (trimmed.startsWith("::ffff:")) {
    const ipv4Candidate = trimmed.slice(7);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4Candidate)) {
      return ipv4Candidate;
    }
  }
  return trimmed || "unknown";
}

/**
 * Produces a keyed SHA-256 hex digest of the client IP.
 * Raw IP addresses are never persisted or logged.
 */
export function hashIp(rawIp: string, salt: string): string {
  return createHmac("sha256", salt).update(normalizeIp(rawIp)).digest("hex");
}

/**
 * Validates that a string is a canonical 32-byte base58 Solana public key.
 * Returns the parsed PublicKey or null if invalid.
 */
export function parseCanonicalPubkey(raw: unknown): PublicKey | null {
  if (typeof raw !== "string" || raw.length < 32 || raw.length > 44) {
    return null;
  }
  try {
    const pubkey = new PublicKey(raw);
    if (pubkey.toBytes().length !== 32) {
      return null;
    }
    if (pubkey.toBase58() !== raw) {
      return null;
    }
    return pubkey;
  } catch {
    return null;
  }
}
