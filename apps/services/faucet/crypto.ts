import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { PublicKey } from "@solana/web3.js";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * Encodes arbitrary bytes (such as a 64-byte Ed25519 signature) into canonical base58.
 */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }

  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }

  const digits: number[] = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i += 1) {
      const value = (digits[i] ?? 0) * 256 + carry;
      digits[i] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let encoded = "1".repeat(leadingZeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    encoded += BASE58_ALPHABET[digits[i] ?? 0] ?? "";
  }
  return encoded;
}

function expandIpv6Groups(ipv6: string): number[] | null {
  let addr = ipv6.toLowerCase();

  // Handle embedded IPv4 tail (e.g. ::ffff:192.0.2.128)
  const lastColon = addr.lastIndexOf(":");
  const tail = lastColon >= 0 ? addr.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    const octets = tail.split(".").map((part) => Number(part));
    if (
      octets.length !== 4 ||
      octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
    ) {
      return null;
    }
    const hi = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0);
    const lo = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0);
    addr = `${addr.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }

  const halves = addr.split("::");
  if (halves.length > 2) {
    return null;
  }

  const parsePart = (part: string): number[] | null => {
    if (part.length === 0) {
      return [];
    }
    const rawGroups = part.split(":");
    const values: number[] = [];
    for (const group of rawGroups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) {
        return null;
      }
      values.push(Number.parseInt(group, 16));
    }
    return values;
  };

  if (halves.length === 1) {
    const groups = parsePart(halves[0] ?? "");
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parsePart(halves[0] ?? "");
  const right = parsePart(halves[1] ?? "");
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Normalizes a raw IP address before hashing:
 * - Strips optional ":port" suffixes on IPv4 or bracketed IPv6 addresses
 * - Strips IPv6 zone identifiers (e.g. "%eth0")
 * - Unwraps IPv4-mapped IPv6 addresses (::ffff:a.b.c.d or ::ffff:xxxx:yyyy) to IPv4
 * - Buckets all other IPv6 addresses to their /64 network prefix so rotating host
 *   interface identifiers inside one /64 allocation share a single rate-limit bucket.
 */
export function normalizeIp(rawIp: string): string {
  const trimmed = rawIp.trim().toLowerCase();
  if (trimmed.length === 0) {
    return "unknown";
  }

  // Strip optional bracketed IPv6 + optional ":port" (e.g. "[::1]:443" or "[::1]")
  let unwrapped = trimmed;
  if (unwrapped.startsWith("[")) {
    const closeBracket = unwrapped.indexOf("]");
    if (closeBracket > 1) {
      const rest = unwrapped.slice(closeBracket + 1);
      if (rest.length === 0 || /^:\d+$/.test(rest)) {
        unwrapped = unwrapped.slice(1, closeBracket);
      }
    }
  } else {
    // Strip optional ":port" suffix from IPv4 (e.g. "203.0.113.5:54321")
    const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(unwrapped);
    if (ipv4WithPort?.[1] && isIP(ipv4WithPort[1]) === 4) {
      unwrapped = ipv4WithPort[1];
    }
  }

  const zoneIdx = unwrapped.indexOf("%");
  const candidate = zoneIdx >= 0 ? unwrapped.slice(0, zoneIdx) : unwrapped;

  const ipVersion = isIP(candidate);
  if (ipVersion === 4) {
    return candidate;
  }

  if (ipVersion === 6) {
    const groups = expandIpv6Groups(candidate);
    if (groups) {
      const isIpv4Mapped =
        groups[0] === 0 &&
        groups[1] === 0 &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0xffff;
      if (isIpv4Mapped) {
        const g6 = groups[6] ?? 0;
        const g7 = groups[7] ?? 0;
        return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      }

      const prefix = groups
        .slice(0, 4)
        .map((group) => group.toString(16).padStart(4, "0"))
        .join(":");
      return `${prefix}::/64`;
    }
  }

  return candidate || "unknown";
}

/**
 * Produces a keyed SHA-256 hex digest of the normalized client IP (or IPv6 /64 bucket).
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
