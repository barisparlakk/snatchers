# Spike S-SP1 — ER Movement Latency & Slot Time

- **Status:** LOCAL benchmark complete; **Devnet run pending (wallet unfunded)**.
- **Date:** 2026-12-21
- **Code:** [`spikes/sp1/`](../../spikes/sp1/README.md) (`programs/sp1-pos/src/lib.rs`, `scripts/bench.ts`)

---

## 1. Summary & Key Findings

1. **Toolchain & Session Keys verified:** `anchor-lang = "1.2.2"` + `ephemeral-rollups-sdk = "0.20.1"` + `session-keys = "3.1.1"` (`SessionTokenV2`) compile cleanly under Rust `1.89.0` / Agave `3.1.10` (`--tools-version v1.52 --arch v0`) with zero warnings, and execute 0-SOL `move_pos(x, y)` transactions on the ER using `SessionTokenV2` (`topUp = false`).
2. **LOCAL ER execution overhead is ~1.4 ms (p50) with 0% failures:** Over a full 2-minute local run (3 clients × 10 Hz = 3,600 moves, 7,200 peer echoes), self send→WS echo was **1.37 ms p50 / 2.71 ms p95 / 12.97 ms p99**, peer send→WS echo was **1.35 ms p50 / 2.63 ms p95 / 5.15 ms p99**, and **3,600 / 3,600 (0.000% failure)** moves applied onchain with **100% exact WS delivery** (`0` coalesced). A 6-client full-room check (60 tx/s) held **1.75 ms p50 / 3.30 ms p95 / 8.18 ms p99** with 0% failures.
3. **Critical slot-clock finding (5× local vs devnet mismatch):** Local `ephemeral-validator@2.0.3` ticks at **20.00 slots/s (50.01 ms/slot)**, whereas live MagicBlock devnet ERs (`devnet-eu`, `devnet-us`, `devnet-as`, queried read-only via `getRoutes` + `getSlot`) tick at **~100.0 slots/s (~10.0 ms/slot)**. All slot-based timers in Snatchers (`end_slot`, `lock_until_slot`, `stunned_until_slot`, movement rate-limit window, Hydra crank `interval_slots`) **must be parameterized by `ms_per_slot`** rather than hardcoded to one environment.
4. **Local validator compatibility finding:** `@magicblock-labs/ephemeral-validator@2.1.3` and `2.2.0` bundle `DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh.so` compiled for **SBPF v3 (`Flags: 0x3`)**, which Agave `3.1.10`'s `solana-test-validator` fails to execute (`Unsupported program id` / `Program is not deployed`). Pinning local `mb-stack` to `@magicblock-labs/ephemeral-validator@2.0.3` (SBPF v0 `DELeGG...so`, Validator 2.x) boots cleanly on Agave `3.1.10`.
5. **Provisional movement parameters (must be confirmed on devnet):** `max_step = 32 px` unencumbered (`20 px` carrying) with a `1.0 s` sliding window of **`12 moves / 1.0 s`** (`100` ER slots on devnet; `20` slots locally) and **no strict single-slot inter-move rejection** (see §5).

---

## 2. Method

### 2.1 Program (`spikes/sp1/programs/sp1-pos`)

- **Program ID:** `HXEbXdRDSEiyDxJ4i1e4527WHrGG4Zaks87CbQydeiZV`
- **Dependencies:** `anchor-lang = "1.2.2"`, `ephemeral-rollups-sdk = "0.20.1"` (`["anchor"]`), `session-keys = "3.1.1"` (`["no-entrypoint"]`, `idl-build = ["anchor-lang/idl-build", "session-keys/idl-build"]`).
- **State (`Pos` PDA, seeds `["pos", authority]`, 60 bytes total):**

| Offset | Field | Type | Purpose |
| --- | --- | --- | --- |
| `0..8` | discriminator | `[u8; 8]` | Anchor account discriminator |
| `8..40` | `authority` | `Pubkey` | Client wallet authority |
| `40..42` | `x` | `u16` (LE) | X coordinate in arena (`0..1920`) |
| `42..44` | `y` | `u16` (LE) | Y coordinate in arena (`0..1280`) |
| `44..52` | `seq` | `u64` (LE) | Monotonic counter incremented on every `move_pos` |
| `52..60` | `last_slot` | `u64` (LE) | Onchain `Clock::get()?.slot` recorded on the ER |

- **Instructions:**
  - `initialize()` (L1) — creates `Pos` PDA (`init_if_needed`).
  - `delegate()` (L1) — delegates `Pos` PDA via `#[delegate]` (`UncheckedAccount` + `DelegateConfig { validator: remaining_accounts[0] }`), wallet-authority only.
  - `move_pos(x: u16, y: u16)` (ER) — updates `x`, `y`, `seq += 1`, `last_slot = Clock::get()?.slot`; authenticated via `#[session_auth_or(..., SessionError::InvalidToken)]` (`SessionTokenV2` or authority fallback).
  - `undelegate()` (ER) — commits and undelegates `Pos` back to L1 via `MagicIntentBundleBuilder::commit_and_undelegate`.

### 2.2 Benchmark Harness (`spikes/sp1/scripts/bench.ts`)

1. **L1 setup per client (`N = 3` default, staggered by `100 ms / N`):** generates an ephemeral authority keypair and a 0-SOL `sessionSigner` keypair; funds the authority on L1, calls `initialize()`, creates a `SessionTokenV2` (`topUp = false`, 1 h expiry) via `@magicblock-labs/gum-sdk` (`3.0.10`), and delegates `Pos` to the target ER validator.
2. **Warmup:** waits until every `Pos` is live on ER, sends 1 confirmed `move_pos` per client signed strictly by its 0-SOL `sessionSigner` to verify session auth end-to-end before timing starts.
3. **WebSocket subscriptions:** opens one ER `Connection` (`wsEndpoint`, commitment `confirmed`) per client; every client subscribes via `onAccountChange` to **all** clients' `Pos` PDAs (`N × N` subscriptions).
4. **10 Hz send loop:** each client walks a deterministic serpentine path with exact 20 px steps inside `1920 × 1280` (matching 200 px/s @ 10 Hz) so every `(x, y)` pair is unique across the full 2-minute run (immune to `seq` shifts if a tx drops). Transactions reuse a background-refreshed ER blockhash (every 2 s) and submit fire-and-forget via `sendRawTransaction(rawTx, { skipPreflight: true, maxRetries: 0 })` matching `docs/ARCHITECTURE.md` §8.
5. **Metrics captured:**
   - **Self send→WS echo:** `t_ws_recv - t_send` on the sender's own `onAccountChange`.
   - **Peer send→WS echo:** `t_ws_recv - t_send` on every other client's `onAccountChange`.
   - **Coalescing vs failure:** updates superseded by a later `(x, y)` before WS push are counted separately as `coalesced`; true onchain failure rate is computed from `(totalSent - (finalSeq - initialSeq)) / totalSent` and cross-checked with batched `getSignatureStatuses`.
   - **ER slot time:** `(endSlot - startSlot) / elapsedSec` via `getSlot`, 1-second periodic `getSlot` samples, `onSlotChange` notifications, and onchain `Pos.last_slot` (`Clock::get()?.slot`) deltas.
6. **Teardown:** undelegates all `Pos` accounts back to L1 and sweeps unused temporary authority SOL back to the payer wallet.

---

## 3. LOCAL Benchmark Results

> **IMPORTANT — LOCAL LOOPBACK NUMBERS ONLY:** All movement latency numbers below were measured against a local `mb-stack` (`@magicblock-labs/ephemeral-validator@2.0.3`, `core 2.0.3`, `solana-core 4.2.2`, WSL Ubuntu 24.04, `127.0.0.1:7799` / `ws://127.0.0.1:7800`). They isolate ER execution, session-key verification, serialization, and WebSocket fan-out overhead with **~0 ms network RTT**. Real devnet latency will equal **local processing time + WAN RTT + public validator queuing**.

### 3.1 Main Run — 3 Clients × 10 Hz × 120 s (LOCAL)

Command:

```bash
cd spikes/sp1
pnpm run bench:local -- --clients 3 --rate 10 --duration 120 --out results/local-3c-10hz-120s.json
```

| Metric | LOCAL Value | Notes |
| --- | --- | --- |
| Workload | 3 clients × 10 Hz × 120 s | 30 tx/s aggregate, `SessionTokenV2`, `confirmed` |
| Moves sent / applied onchain | `3,600 / 3,600` | `0` send errors, `0` onchain tx errors |
| Failure rate | **`0.000%`** | Verified via both `Pos.seq` and `getSignatureStatuses` |
| WS self delivery | `3,600` exact / `0` coalesced | `100.0%` accounted |
| **Self send→WS echo** | **p50 `1.37 ms` · p95 `2.71 ms` · p99 `12.97 ms`** | min `0.87 ms`, max `43.21 ms`, mean `1.78 ms` (`n = 3,600`) |
| **Peer send→WS echo** | **p50 `1.35 ms` · p95 `2.63 ms` · p99 `5.15 ms`** | min `0.79 ms`, max `45.85 ms`, mean `1.62 ms` (`n = 7,200`) |
| **LOCAL ER slot rate (`getSlot`)** | **`20.00 slots/s` (`50.01 ms/slot`)** | `2,459` slots in `122.97 s`; 1 s window min `19.82`, p50 `20.00`, max `20.13` |
| **LOCAL ER `Clock::slot` rate** | **`20.00 slots/s`** | Exact agreement with `getSlot`; `2,477` `slotSubscribe` notifications |
| L1 SOL cost (measured locally) | `~2.4009 SOL` deploy + `~0.0190 SOL` / run | One-time deploy for 337 KB `.so`; `~0.0063 SOL`/client net after sweep |

Per-client self send→WS echo breakdown (LOCAL, 1,200 moves each):

| Client | Sent / Applied | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Mean (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| Client 0 | `1,200 / 1,200` | `1.21` | `2.66` | `37.51` | `43.21` | `1.83` |
| Client 1 | `1,200 / 1,200` | `1.46` | `2.96` | `17.39` | `25.17` | `1.93` |
| Client 2 | `1,200 / 1,200` | `1.43` | `2.57` | `3.34` | `21.68` | `1.59` |

### 3.2 Bonus Run — 6 Clients × 10 Hz × 15 s (Full Snatchers Room, LOCAL)

Command:

```bash
cd spikes/sp1
pnpm run bench:local -- --clients 6 --rate 10 --duration 15 --out results/local-6c-10hz-15s.json
```

| Metric | LOCAL Value (6 clients, 60 tx/s) |
| --- | --- |
| Moves sent / applied | `900 / 900` (`0.000%` failure, `100%` exact WS delivery) |
| Self send→WS echo (`n = 900`) | p50 `1.75 ms` · p95 `3.30 ms` · p99 `8.18 ms` (max `37.42 ms`) |
| Peer send→WS echo (`n = 4,500`) | p50 `1.74 ms` · p95 `3.26 ms` · p99 `8.07 ms` (max `42.53 ms`) |
| LOCAL ER slot rate | `20.01 slots/s` (`49.96 ms/slot`; `Clock` mean `20.00 slots/s`) |

**Local takeaway:** Notice that self and peer WS echoes arrive in **~1.4–1.8 ms**, far faster than the **50 ms** local slot boundary! That confirms MagicBlock's ER executes incoming transactions immediately upon arrival and pushes `accountSubscribe` notifications without waiting for a full block/slot boundary. Occasional `20–45 ms` p99/max spikes align with Node.js GC / local slot rollovers.

### 3.3 Read-Only Live Devnet ER Slot-Rate Probe (0 SOL, No Writes)

While movement writes are pending wallet funding, read-only JSON-RPC calls (`getRoutes` on `https://devnet-router.magicblock.app` and a 5-second `getSlot` delta on each regional ER, 2026-12-21) verified live devnet ER slot timing:

| Devnet ER | Validator Identity | Advertised `blockTimeMs` | Measured `getSlot` Rate (5 s) | Measured `ms/slot` |
| --- | --- | --- | --- | --- |
| EU (`devnet-eu.magicblock.app`, `core 2.2.0`) | `MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e` | `10 ms` (`baseFee: 0`) | `100.30 slots/s` | `9.97 ms` |
| US (`devnet-us.magicblock.app`) | `MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd` | `10 ms` (`baseFee: 0`) | `99.96 slots/s` | `10.00 ms` |
| AS (`devnet-as.magicblock.app`) | `MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57` | `10 ms` (`baseFee: 0`) | `100.16 slots/s` | `9.98 ms` |

Every public devnet ER ticks at **100 slots/s (10 ms/slot)** — exactly **5×** the local `ephemeral-validator` default (`20 slots/s`, `50 ms/slot`).

---

## 4. Devnet Results: Pending (Wallet Unfunded)

- **Blocker:** The devnet deployer wallet (`~/.config/solana/id.json`, pubkey `GqSCEFynPuFAugVuDhiEbcPrhQgtT1tXAgLyiKD3dnby`) holds **`0 SOL`** and the public devnet faucet returned a rate-limit error on a single attempt.
- **Funding needed:** At least **`~2.6 SOL`** on devnet for the initial run (`~2.40 SOL` rent to deploy `sp1_pos.so` + `~0.075 SOL` temporary client funding, of which `~0.056 SOL` is swept back at teardown; subsequent runs need `< 0.05 SOL`).
- **Exact one-command devnet run (once funded):**

```bash
cd spikes/sp1 && pnpm run bench:devnet -- --clients 3 --rate 10 --duration 120 --out results/devnet-eu-3c-10hz-120s.json
```

(Defaults to EU devnet ER `https://devnet-eu.magicblock.app` / `MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e`; pass `--er-rpc`, `--er-ws`, and `--validator` for US or AS per [`spikes/sp1/README.md`](../../spikes/sp1/README.md).)

Once executed, replace this section's placeholder table with the output JSON values and confirm or adjust the provisional recommendations in §5:

| Metric | Devnet Value |
| --- | --- |
| Moves sent / applied / failure rate | _pending devnet run_ |
| Self send→WS echo (p50 / p95 / p99) | _pending devnet run_ |
| Peer send→WS echo (p50 / p95 / p99) | _pending devnet run_ |
| Devnet ER slot rate (`getSlot` / `Clock::slot`) | _pending devnet run (read-only probe: ~100 slots/s)_ |

---

## 5. Provisional Recommendations: `max_step` & `move` Rate Limit

> **Provisional — must be confirmed by the devnet run (§4).** Local loopback latency (`1.4 ms` p50) does not include internet jitter, browser timer drift, or devnet ER queueing. Re-check p95/p99 jitter and coalescing once devnet results are collected.

### 5.1 Design Baseline (`docs/GAME_DESIGN.md` & `docs/ARCHITECTURE.md`)

- Arena: `1920 × 1280 px` (`32 px` tiles)
- Base speed: **`200 px/s`** → **`20 px` per 100 ms tick** at `10 Hz`
- Carrying speed: **`120 px/s`** → **`12 px` per 100 ms tick** at `10 Hz`
- Onchain fields already in `PlayerState`: `x: u16`, `y: u16`, `last_move_slot: u64`, `moves_in_window: u8`.

### 5.2 Provisional `max_step`

Use **squared Euclidean distance** (`dx * dx + dy * dy <= max_step * max_step`) in integer arithmetic (no floating point in SBPF):

| State | Nominal step @ 10 Hz | Provisional `max_step` | Squared bound (`dx² + dy²`) | Headroom over nominal |
| --- | --- | --- | --- | --- |
| Unencumbered (`200 px/s`) | `20 px` | **`32 px`** | `<= 1024` | `1.60×` (tolerates up to `60 ms` tick stretch) |
| Carrying (`120 px/s`) | `12 px` | **`20 px`** | `<= 400` | `1.67×` (tolerates up to `67 ms` tick stretch) |

**Reasoning:**
- Keeping `32 px` unencumbered matches `docs/GAME_DESIGN.md` §4 and equals exactly 1 tile width (so a single validated endpoint check cannot easily tunnel through a 1-tile-thick base wall; `S-06` should still check the midpoint or Bresenham step for diagonals across corners).
- Adding a separate **`20 px`** carrying cap prevents a thief from exploiting the `32 px` unencumbered bound to escape at 160%+ carry speed.
- If the devnet run shows p99 send→echo jitter `> 80 ms` causing false `TooFast` reconciliations, raise `max_step` to `36–40 px` (unencumbered) / `24 px` (carrying) while relying on the velocity/window cap below to block speed hacks.

### 5.3 Provisional `move` Rate Limit

| Parameter | Devnet (`10 ms/slot`) | Local (`50 ms/slot`) | Formula (`ms_per_slot`) |
| --- | --- | --- | --- |
| Rate-limit window (`MOVE_WINDOW_SLOTS`) | **`100 slots`** (`1.0 s`) | **`20 slots`** (`1.0 s`) | `1000 / ms_per_slot` |
| Max moves per window (`MAX_MOVES_PER_WINDOW`) | **`12`** | **`12`** | `10 Hz + 2` burst headroom |
| Hard minimum inter-move slot gap | **None (`0` slots)** | **None (`0` slots)** | Do not reject burst arrivals |

**Reasoning:**
1. **Why `12 moves / 1.0 s` instead of `10`:** On a real internet connection, two consecutive 10 Hz transactions sent `100 ms` apart can arrive `20 ms` apart after a short WAN jitter spike, landing 11–12 transactions in a single 1-second slot window even for an honest client. Allowing `12` moves per 1-second window avoids spurious `TooFast` rubber-banding.
2. **Why NO strict per-move slot gap (e.g. `slot - last_move_slot >= 8`):** On a `10 ms/slot` devnet ER, two buffered packets arriving `15 ms` apart land `1–2` slots apart and would constantly fail a strict gap check, destroying movement feel.
3. **Preventing max-step × burst speed hacks (`S-06`):** With `max_step = 32 px` and `12 moves/s`, a naive check alone would allow up to `384 px/s` (`1.92×` base speed). Because `PlayerState` already stores `last_move_slot` and `moves_in_window`, `S-06` should also enforce a **per-window cumulative distance cap** (or slot-elapsed distance budget) of **`240 px / 1.0 s`** unencumbered (`1.20×` base speed) and **`144 px / 1.0 s`** carrying (`1.20×` carry speed) — either by tracking `dist_in_window: u16` or checking `dist <= speed_px_per_slot * delta_slots + 16 px` — which keeps honest jitter tolerant while capping worst-case speed cheating to `< 20%`.
4. **Slot-rate parameterization for `S-03` / `S-04` / `S-10`:** Because local `mb-stack` runs at `50 ms/slot` while devnet ERs run at `10 ms/slot`, store `ms_per_slot` in `game-config.json` (or `Room` init parameters) rather than assuming a single global constant; e.g., Hydra `crank_tick` at `1 Hz` needs `interval_slots = 100` on devnet and `interval_slots = 20` on local `mb-stack`.

---

## 6. Integration Notes for B-04 (Netcode Spike)

`B-04` (`spikes/b04-netcode/`) can target `sp1_pos` directly:

- **Program ID:** `HXEbXdRDSEiyDxJ4i1e4527WHrGG4Zaks87CbQydeiZV`
- **Local stack:** `cd spikes/sp1 && pnpm install && pnpm run stack:local` (L1 `http://127.0.0.1:8899`, ER RPC `http://127.0.0.1:7799`, ER WS `ws://127.0.0.1:7800`, validator `mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev`; do not send plain ER writes to port `6699`, which is the auth-gated PER query-filtering-service).
- **PDA:** `PublicKey.findProgramAddressSync([Buffer.from("pos"), authority.toBuffer()], PROGRAM_ID)`
- **Account decode:** 60-byte `Pos` layout in §2.1; `x` at offset `40` (`u16 LE`), `y` at offset `42` (`u16 LE`), `seq` at offset `44` (`u64 LE`), `lastSlot` at offset `52` (`u64 LE`).
- **Send pattern:** Pre-fetch ER blockhash every ~2 s, sign `movePos(x, y)` with the 0-SOL `SessionTokenV2` signer, submit via `sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 })`, and subscribe to all players' `Pos` PDAs on the direct regional ER WS endpoint (never the Magic Router URL).
