export interface Logger {
  info(entry: Record<string, unknown>): void;
  warn(entry: Record<string, unknown>): void;
  error(entry: Record<string, unknown>): void;
}

const REDACTED = "[REDACTED]";

/** Replaces every occurrence of any non-empty secret string with `[REDACTED]`. */
export function redactText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0 && out.includes(secret)) {
      out = out.split(secret).join(REDACTED);
    }
  }
  return out;
}

/** Formats an unknown error cleanly while ensuring secrets never appear in the string. */
export function formatError(err: unknown, secrets: readonly string[] = []): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactText(raw, secrets);
}

function sanitizeValue(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (depth > 6) {
    return "[TRUNCATED]";
  }
  if (typeof value === "string") {
    return redactText(value, secrets);
  }
  if (typeof value === "bigint") {
    return value.toString(10);
  }
  if (value instanceof Error) {
    return redactText(value.message, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, secrets, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key.toLowerCase().includes("service_role") || key.toLowerCase().includes("servicerole")) {
        out[key] = REDACTED;
      } else {
        out[key] = sanitizeValue(entry, secrets, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Structured JSON logger matching the services house style, with automatic BigInt
 * serialization and recursive scrubbing of configured secret values.
 */
export function createJsonLogger(secrets: readonly string[] = []): Logger {
  const nonEmptySecrets = secrets.filter((secret) => secret.length > 0);

  const emit = (
    level: "info" | "warn" | "error",
    sink: (line: string) => void,
    entry: Record<string, unknown>,
  ): void => {
    const payload = sanitizeValue(
      { level, timestamp: new Date().toISOString(), ...entry },
      nonEmptySecrets,
    );
    sink(JSON.stringify(payload));
  };

  return {
    info(entry) {
      emit("info", (line) => console.log(line), entry);
    },
    warn(entry) {
      emit("warn", (line) => console.warn(line), entry);
    },
    error(entry) {
      emit("error", (line) => console.error(line), entry);
    },
  };
}

export const jsonLogger: Logger = createJsonLogger();
