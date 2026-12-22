#!/usr/bin/env node
// Checks the live services right now, from this machine: node infra/monitoring/check.mjs
// Exit code: 0 all good, 1 something is down, 2 everything answers but something needs attention.

const SITE_URL = "https://playsnatchers.vercel.app";
const FAUCET_URL = "https://snatchers-faucet.onrender.com/health";
const WATCHER_URL = "https://snatchers-faucet.onrender.com/watcher/healthz";
const RPC_URL = "https://rpc.magicblock.app/devnet";
const TREASURY = "YzbmLuByEVgrLJarBFBDpMZE6Zv8XoL1hcHCozs24jy";
const LOW_BALANCE_SOL = 2;
const LAMPORTS_PER_SOL = 1_000_000_000;
/** The free Render instance needs up to a minute to wake after a pause. */
const TIMEOUT_MS = 75_000;
const SLOW_MS = 5_000;

const down = (detail) => ({ level: "DOWN", detail });
const warn = (detail) => ({ level: "WARN", detail });
const ok = (detail) => ({ level: "OK", detail });

async function request(url, init) {
  const startedAt = performance.now();
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await response.text();
  return { status: response.status, text, ms: Math.round(performance.now() - startedAt) };
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

async function checkSite() {
  const { status, text, ms } = await request(SITE_URL);
  if (status !== 200) return down(`HTTP ${status}`);
  if (!/snatchers/i.test(text)) return down("answered 200, but the page is not Snatchers");
  return ms > SLOW_MS ? warn(`slow, ${ms} ms`) : ok(`${ms} ms`);
}

async function checkFaucet() {
  const { status, text, ms } = await request(FAUCET_URL);
  const body = parseJson(text);
  if (status !== 200 || body?.ok !== true)
    return down(`HTTP ${status}, ok=${body?.ok ?? "missing"}`);
  if (body.treasuryPubkey !== TREASURY)
    return down(`pays from another treasury: ${body.treasuryPubkey}`);
  return ms > SLOW_MS
    ? warn(`slow, ${ms} ms (the free instance may be waking up or busy)`)
    : ok(`${ms} ms`);
}

async function checkWatcher() {
  const { status, text, ms } = await request(WATCHER_URL);
  const body = parseJson(text);
  if (status !== 200 || body?.ok !== true) {
    return down(
      `HTTP ${status}, status=${body?.status ?? "missing"}, lagMs=${body?.lagMs ?? "unknown"}`,
    );
  }
  const { l1, er } = body.connections;
  const detail =
    `${ms > SLOW_MS ? "slow, " : ""}${ms} ms, lag ${body.lagMs ?? "unknown"} ms, connections l1=${l1} er=${er}, ` +
    `${body.counters.dbWriteErrors} failed database writes since its start`;
  const healthy = l1 === "connected" && er === "connected" && ms <= SLOW_MS;
  return healthy ? ok(detail) : warn(detail);
}

async function checkTreasury() {
  const { status, text } = await request(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [TREASURY] }),
  });
  const lamports = parseJson(text)?.result?.value;
  if (status !== 200 || typeof lamports !== "number")
    return down(`no balance from the RPC, HTTP ${status}`);
  const sol = lamports / LAMPORTS_PER_SOL;
  const detail = `${sol.toFixed(3)} devnet SOL`;
  return sol < LOW_BALANCE_SOL
    ? warn(`${detail}, under ${LOW_BALANCE_SOL}: top it up`)
    : ok(detail);
}

const checks = [
  ["site", checkSite],
  ["faucet", checkFaucet],
  ["watcher", checkWatcher],
  ["treasury", checkTreasury],
];

const results = await Promise.all(
  checks.map(([, check]) =>
    check().catch((error) =>
      down(
        error.name === "TimeoutError"
          ? `no answer within ${TIMEOUT_MS / 1000} s`
          : (error.cause?.message ?? error.message),
      ),
    ),
  ),
);

console.log(`Snatchers live check, ${new Date().toISOString()}`);
results.forEach(({ level, detail }, i) => {
  console.log(`${level.padEnd(5)} ${checks[i][0].padEnd(9)} ${detail}`);
});

const levels = results.map((result) => result.level);
process.exitCode = levels.includes("DOWN") ? 1 : levels.includes("WARN") ? 2 : 0;
