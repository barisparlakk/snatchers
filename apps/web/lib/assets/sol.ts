/** SOL amounts. Lamports stay `bigint`; user input is parsed as a decimal string, never a float. */

const SOL_DECIMALS = 9;
const LAMPORTS_PER_SOL = 1_000_000_000n;
const MAX_U64 = (1n << 64n) - 1n;
/** Longest whole part a u64 lamport amount can have (18,446,744,073 SOL). */
const MAX_WHOLE_DIGITS = 11;

export type SolParseError =
  | "empty"
  | "not-a-number"
  | "comma"
  | "too-many-decimals"
  | "zero"
  | "too-large";

export type SolParseResult =
  | { readonly ok: true; readonly lamports: bigint }
  | { readonly ok: false; readonly error: SolParseError };

export const SOL_PARSE_MESSAGES: Readonly<Record<SolParseError, string>> = {
  empty: "Enter a price in SOL.",
  "not-a-number": "Use digits only, like 0.5 or 12.",
  comma: "Use a dot for decimals, like 0.5.",
  "too-many-decimals": "SOL has at most 9 decimal places.",
  zero: "The price must be more than 0.",
  "too-large": "That price is too large.",
};

/** Parses a SOL price typed by a person into lamports. */
export function parseSolToLamports(input: string): SolParseResult {
  const text = input.trim();
  if (text.length === 0) return { ok: false, error: "empty" };
  if (text.includes(",")) return { ok: false, error: "comma" };

  const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
  const whole = (match?.[1] ?? "").replace(/^0+/, "");
  const fraction = match?.[2] ?? "";
  if (!match || text === ".") return { ok: false, error: "not-a-number" };
  if (fraction.length > SOL_DECIMALS) return { ok: false, error: "too-many-decimals" };
  if (whole.length > MAX_WHOLE_DIGITS) return { ok: false, error: "too-large" };

  const lamports =
    BigInt(whole || "0") * LAMPORTS_PER_SOL + BigInt(fraction.padEnd(SOL_DECIMALS, "0"));
  if (lamports === 0n) return { ok: false, error: "zero" };
  if (lamports > MAX_U64) return { ok: false, error: "too-large" };
  return { ok: true, lamports };
}

/** Groups the digits of a non-negative integer with commas. */
export function groupDigits(value: bigint): string {
  return value.toString(10).replace(/\B(?=(\d{3})+$)/g, ",");
}

/** Formats lamports as an exact SOL amount without trailing zeros, e.g. `1,250.5`. */
export function formatLamports(lamports: bigint): string {
  const whole = groupDigits(lamports / LAMPORTS_PER_SOL);
  const fraction = (lamports % LAMPORTS_PER_SOL)
    .toString(10)
    .padStart(SOL_DECIMALS, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
