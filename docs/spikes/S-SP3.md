# Spike S-SP3 — Ephemeral Rollup Hydra Crank Reliability, Cancellation & Compute Budget

- **Status:** LOCAL benchmark complete (5-minute 1 Hz reliability, cancellation + rent refund, account fan-out ceiling, and exact CU binary search); **Devnet run pending (wallet unfunded)**.
- **Date:** 2026-12-21
- **Code:** [`spikes/sp3/`](../../spikes/sp3/README.md) (`programs/sp3-crank/src/lib.rs`, `scripts/local-stack.ts`, `scripts/bench.ts`)

---

## 1. Summary & Key Findings

1. **Toolchain & Hydra Ephemeral Crank verified on `0.20.1`:** `anchor-lang = "1.2.2"` + `ephemeral-rollups-sdk = { version = "0.20.1", features = ["anchor", "crank"] }` + `hydra-api = "0.2"` (`0.2.2`) compile cleanly under Rust `1.89.0` / Agave `3.1.10` (`--tools-version v1.52 --arch v0`) with zero warnings and zero Clippy findings, and run end-to-end against local `ephemeral-validator@2.0.3` + `hydra-cranker@0.2.2`.
2. **100% 1 Hz tick reliability over 5 minutes (LOCAL):** Over `300 s` (`6,000` ER slots at `interval_slots = 20`, `50.00 ms/slot`), **`301 / 301` scheduled ticks executed onchain (`0` missed ticks)**, **`300 / 300` intervals were exactly `20` ER slots**, and **cumulative slot drift was `0` slots** (`-0.56 ms` wall-clock drift over 5 minutes). Every trigger landed at a constant **`+1` slot (`~50.0 ms`)** lag after `next_exec_slot`; inter-tick wall-clock jitter (`|Δt - 1000 ms|`) was **`0.40 ms` p50 / `1.77 ms` p95 / `3.91 ms` p99 / `7.97 ms` max**.
3. **Clean cancellation & 100% ephemeral rent refund:** Cancelling an active infinite (`iterations = 0`) Hydra crank via `hydra_cpi::cancel` closed the crank account immediately, refunded **`9,280 / 9,280` lamports (100%)** from `MAGIC_ACCOUNT_VAULT_ID` back to the sponsor PDA, produced **`0` stray ticks** over a 5-second post-cancel observation window, and allowed re-scheduling a new 2-tick crank using the refunded rent (`2 / 2` executed and stopped naturally on exhaustion).
4. **Massive compute & account headroom for Snatchers `crank_tick`:**
   - A minimal `tick()` (Hydra `Trigger` + `require_hydra_crank` + counter update) uses **`5,303 CU`**.
   - A realistic **1× Snatchers full-room income settlement** (`6` delegated `SimBase` PDAs × `6` pedestals = `36` pedestal updates with lock/insurance expiry checks) uses **`18,149 CU`** (`127 CU` marginal cost per pedestal update + `13,577 CU` base overhead).
   - A **13-account full Snatchers room** (`Counter`/`Room` + `12` writable PDAs mirroring `6 Base + 6 PlayerState` + `Instructions` sysvar = `14` scheduled metas) succeeds at **`30,995 CU`** — well below the **`27`-meta (`25` extra accounts)** legacy-transaction ceiling (`28` metas fails at `schedule_tick` with `1,258 > 1,232` bytes).
   - Binary search confirmed **`3,042` pedestal updates (`399,911 CU`)** max at `cu_limit = 0` (2-instruction `400,000 CU` Solana default) and **`10,915` pedestal updates (`1,399,932 CU`)** max at `cu_limit = 1,400,000` (`hydra-cranker` emits `ComputeBudget::SetComputeUnitLimit`, adding `150 CU`). **Snatchers does NOT need lazy round-robin income accrual for CU reasons.**
5. **Critical SDK & Hydra integration traps caught:**
   - **`HYDRA_PROGRAM_ID` trap (both Rust and TS):** `ephemeral_rollups_sdk::consts::HYDRA_PROGRAM_ID` and `@magicblock-labs/ephemeral-rollups-sdk@0.20.1`'s `HYDRA_PROGRAM_ID` both point to the **base-layer** Hydra program (`Hydra17i1feui9deaxu6d1TzSQMRNHeBRkDR1Awy7zea`). Ephemeral cranks **must** use `hydra_api::ephemeral::ID` = **`eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf`**.
   - **Rent refund destination:** On ephemeral cranks, `hydra_cpi::cancel` refunds vault rent to **`authority`** (must be writable signer), not `recipient`. Set `authority = room_pda` (the same delegated PDA as `sponsor`) so `end_round()` can cancel via PDA signer seeds and recover 100% of ephemeral rent directly into `Room`.
   - **Per-environment `interval_slots`:** Local ER ticks at `50 ms/slot` (`interval_slots = 20` for 1 Hz) while devnet ERs tick at `10 ms/slot` (`interval_slots = 100` for 1 Hz). Never hardcode `interval_slots`.

---

## 2. Method

### 2.1 Program (`spikes/sp3/programs/sp3-crank`)

- **Program ID:** `7H3LrhKEGmskEqXvDZy7CSMw4LHr6RjkX8KcSXmyWDZK`
- **Dependencies:** `anchor-lang = "1.2.2"`, `ephemeral-rollups-sdk = { version = "0.20.1", features = ["anchor", "crank"] }`, `hydra-api = "0.2"` (`0.2.2`).
- **State Accounts:**
  - `Counter` PDA (`["counter", authority, nonce_le_bytes]`, `141` bytes incl. 8-byte discriminator): stores `authority`, `nonce`, active `crank` pubkey, `count`, `start_slot`, `interval_slots`, `first_slot`, `last_slot`, `last_unix_ts`, `work_iters`, `total_income_accrued`, `bump`. Acts as both Hydra crank `sponsor` and cancel `authority`.
  - `SimBase` PDA (`["sim_base", counter, base_idx]`, `138` bytes incl. discriminator): mirrors Snatchers' `Base` + `PlayerState` income settlement state (`counter`, `base_idx`, `cash`, `last_settle_slot`, `lock_until_slot`, `income_milli: [u32; 6]`, `insured_until_slot: [u64; 6]`, `bump`).
- **Instructions:**
  - `initialize(nonce, max_crank_accounts, fund_cranks)` (L1) — creates `Counter` and pre-funds it with exact ephemeral rent via `ephemeral_rent(crank_account_size(region_len_for(metas, data_len)) as u32)`.
  - `init_sim_base(base_idx)` (L1) — creates and populates a 6-pedestal `SimBase` PDA.
  - `delegate_counter(nonce)` / `delegate_sim_base(base_idx)` (L1) — delegates PDAs via `#[delegate]` (`UncheckedAccount` + `DelegateConfig { validator }`).
  - `schedule_tick(args)` (ER) — derives and verifies `[b"crank", counter, seed]` under `hydra_api::ephemeral::ID`, invokes `hydra_cpi::create` with `authority = counter.key()`, `start_slot = Clock::get()?.slot + interval_slots`, `interval_slots`, `remaining = iterations` (`0` = infinite), `cu_limit`, and stores `counter.crank`.
  - `tick()` (ER, crank-only) — calls `require_hydra_crank(&instructions_sysvar, &counter.crank, 0)?`, increments `counter.count`, and records `Clock::slot` / `unix_timestamp`.
  - `tick_work(work_iters: u32)` (ER, crank-only) — calls `require_hydra_crank`, deserializes all `SimBase` accounts in `remaining_accounts`, runs `work_iters` realistic pedestal-income accrual + lock/insurance expiry checks (with `core::hint::black_box` to prevent loop folding), and writes back updated balances.
  - `cancel_crank()` (ER) — invokes `hydra_cpi::cancel(&counter, &crank, &counter, &vault, &magic_program, &[signer_seeds])?`, refunding ephemeral rent from `MAGIC_ACCOUNT_VAULT_ID` back to `counter`, and clears `counter.crank`.
  - `undelegate()` (ER) — commits and undelegates via `MagicIntentBundleBuilder::commit_and_undelegate`.

### 2.2 Benchmark Harness (`spikes/sp3/scripts/bench.ts` & `local-stack.ts`)

1. **Local Hydra stack (`scripts/local-stack.ts`):** boots `mb-stack --cranker` (`@magicblock-labs/ephemeral-validator@2.0.3` + `hydra-cranker@0.2.2`) from a native Linux temp directory (`/tmp/sp3-mb-stack` so `test-ledger/admin.rpc` and `magicblock-test-storage/` avoid WSL `/mnt/c` 9p limitations), with an auto-generated local cranker keypair pre-funded with 10 SOL on local L1 via `--account` and `HYDRA_CRANKER_BASE_RPC_URL=http://127.0.0.1:8899`.
2. **Phase 1 — Auth check, 5-minute 1 Hz reliability, and cancellation:**
   - Verifies direct `tick()` calls fail with `IncorrectAuthority`.
   - Measures live ER slot rate (`getSlot` midpoint probe) and sets `interval_slots = round(1000 / ms_per_slot)`.
   - Schedules an infinite (`iterations = 0`) crank and observes every tick via ER WebSocket `onAccountChange` (`confirmed`, with 250 ms fallback poll) for `300 s`, computing missed ticks, slot lag (`last_slot - (start_slot + (count - 1) * interval_slots)`), inter-tick slots & wall-clock ms, jitter, cumulative drift, and exact CU via `getTransaction(..., { maxSupportedTransactionVersion: 0 })`.
   - Calls `cancel_crank()`, verifies crank account closure, exact lamport refund, 0 stray ticks over 5 s, and re-schedules a 2-tick finite crank using the refunded rent.
3. **Phase 2 — Account fan-out ceiling:** initializes and delegates `32` `SimBase` PDAs, then probes `M = 1, 6, 12, 16, 20, 24, 28` and binary-searches the exact largest `M` that succeeds end-to-end (`schedule_tick` + `hydra-cranker` `Trigger`).
4. **Phase 3 — Max compute per tick (binary search):** using `M = 6` delegated `SimBase` PDAs (`36` pedestals = 1× Snatchers room), measures the 1× baseline (`work_iters = 36`), then runs exponential bracketing + exact ±1 binary search over `work_iters` for both `cu_limit = 0` (default) and `cu_limit = 1,400,000` (`MAX_COMPUTE_UNIT_LIMIT`), capturing exact `computeUnitsConsumed` and whether `SetComputeUnitLimit` was emitted on every passing probe.

---

## 3. LOCAL Benchmark Results

> **IMPORTANT — LOCAL LOOPBACK NUMBERS ONLY:** Measured against local `mb-stack --cranker` (`@magicblock-labs/ephemeral-validator@2.0.3`, `hydra-cranker@0.2.2`, WSL Ubuntu 24.04, L1 `127.0.0.1:8899`, ER `127.0.0.1:7799` / `ws://127.0.0.1:7800`). Local loopback removes WAN RTT and public validator contention; CU budgets, account ceilings, rent math, and Hydra slot advancement semantics are identical to devnet, while real devnet trigger lag/jitter must be confirmed once the devnet wallet is funded (§5).

Command:

```bash
# Terminal 1
cd spikes/sp3 && pnpm run stack:local -- --reset

# Terminal 2
cd spikes/sp3 && pnpm run bench:local -- --duration 300 --out results/local-5min-full.json
```

### 3.1 Phase 1 — 5-Minute 1 Hz Tick Reliability & Cancellation (LOCAL)

| Metric | LOCAL Value | Notes |
| --- | --- | --- |
| Program binary size | `427,808 bytes` (`417.8 KB`) | `sp3_crank.so` (`--tools-version v1.52 --arch v0`) |
| Measured ER slot rate (during 5-min run) | **`20.0000 slots/s` (`49.9999 ms/slot`)** | `6,000` slots in `299.999 s` |
| Configured `interval_slots` | **`20` slots** | `20 × 50.00 ms = 1,000.0 ms` (1 Hz) |
| Direct `tick()` auth check | **Rejected** | `Error processing Instruction 0: Incorrect authority provided` |
| Scheduled ticks (by ER slot) | **`301`** | `start_slot = 702`, `last_slot = 6703` (`6,000`-slot span) |
| Executed ticks onchain | **`301 / 301`** | **`0` missed ticks (`100.00%` reliability)** |
| WS delivery (`onAccountChange`) | **`301 / 301` (`100%`)** | `0` poll fallbacks, `0` coalesced updates |
| Exact `20`-slot intervals | **`300 / 300` (`100%`)** | `min=20 · p50=20 · p95=20 · p99=20 · max=20` slots |
| Trigger slot lag (`actual - expected`) | **`+1` slot constant (`~50.0 ms`)** | `min=1 · p50=1 · p95=1 · p99=1 · max=1` across all 301 ticks |
| Cumulative slot drift (5 min) | **`0` slots** | Hydra advances `next_exec_slot += interval_slots` (no lag accumulation) |
| Cumulative wall-clock drift (5 min) | **`-0.56 ms`** | `299.999 s` wall span for `300` × `1.000 s` intervals |
| Inter-tick wall-clock interval (`n = 300`) | **p50 `999.99 ms` · p95 `1,001.05 ms` · max `1,007.97 ms`** | `min = 995.78 ms`, `p99 = 1,003.04 ms`, `mean = 999.998 ms` |
| Inter-tick jitter (`\|Δt - 1000 ms\|`) | **p50 `0.40 ms` · p95 `1.77 ms` · p99 `3.91 ms` · max `7.97 ms`** | `mean = 0.588 ms` |
| Ideal 1 Hz grid offset (`\|t_k - t_1 - (k-1)·1000\|`) | **p50 `0.77 ms` · p95 `1.44 ms` · p99 `3.93 ms` · max `9.69 ms`** | Bounded around 0 ms for entire 5-minute run |
| Minimal `tick()` compute (`Trigger` + `tick`) | **`5,303 CU`** | Exact (`min=5,303 · max=5,303` across 20 sampled txs) |
| Cancellation (`cancel_crank`) | **Closed immediately (`crankClosed = true`)** | `0` stray ticks over 5 s (`100` slots) post-cancel (`301 -> 301`) |
| Ephemeral rent debit & refund | **`9,280 / 9,280` lamports (`100.0%` refunded)** | `Counter` balance: `1,881,648 -> 1,872,368 -> 1,881,648` |
| Re-schedule after cancel (2-tick finite crank) | **`2 / 2` executed** | Reused refunded rent; stopped naturally upon exhaustion |

### 3.2 Phase 2 — Account Fan-Out Ceiling per Single Hydra Tick (LOCAL)

Tested with `tick_work(work_iters = 6 * M)` across `M` delegated writable `SimBase` PDAs (`total_metas = M + 2`, including `Counter` + `Instructions` sysvar), `cu_limit = 400_000`:

| Extra `SimBase` Accounts (`M`) | Total Scheduled Metas | Pedestal Updates | Result | Compute Units (`CU`) | Notes |
| --- | --- | --- | --- | --- | --- |
| `1` | `3` | `6` | **OK** | `7,797` | — |
| `6` | `8` | `36` | **OK** | `18,364` | Snatchers 6 bases |
| **`12`** | **`14`** | **`72`** | **OK** | **`30,995`** | **Full Snatchers room (`Room` + `6 Base` + `6 PlayerState` + `Sysvar`)** |
| `16` | `18` | `96` | **OK** | `39,381` | — |
| `20` | `22` | `120` | **OK** | `47,793` | — |
| `24` | `26` | `144` | **OK** | `56,205` | — |
| **`25`** | **`27`** | **`150`** | **OK (MAX)** | **`58,269`** | **Largest account fan-out on legacy tx** |
| `26` | `28` | `156` | **FAIL** | — | Failed at `schedule_tick`: `Transaction too large: 1258 > 1232` |
| `28` | `30` | `168` | **FAIL** | — | Failed at `schedule_tick`: `Transaction too large: 1324 > 1232` |

Each additional writable `SimBase` account adds `~2,103 CU` (deserialization + 6 pedestal updates + serialization). Hydra's protocol cap is `MAX_ACCOUNTS = 64`, but legacy transactions without Address Lookup Tables (ALTs) cap practical single-instruction fan-out at **`25` extra accounts (`27` scheduled metas)** — nearly **2×** Snatchers' full 6-player room requirement (`14` metas).

### 3.3 Phase 3 — Max Compute Per Tick Binary Search (LOCAL, 6 `SimBase` PDAs = 36 Pedestals)

Every passing probe returned exact `computeUnitsConsumed` from ER `getTransaction`:

| Regime | `cu_limit` Arg | `SetComputeUnitLimit` Emitted | Max Passing `N` (Pedestal Updates) | Exact CU Consumed | First Failing `N` | Headroom vs 1× Snatchers Room (`36` updates) |
| --- | --- | --- | --- | --- | --- | --- |
| **1× Snatchers Room Baseline** | `0` | `false` | `36` | **`18,149 CU`** | — | `1.0×` (`4.5%` of 400k default, `1.3%` of 1.4M max) |
| **Default Hydra (`cu_limit = 0`)** | `0` | `false` | **`3,042`** | **`399,911 CU`** | `3,043` (`400,038 > 400k`) | **`84.5×`** |
| **Max Hydra (`cu_limit = 1,400,000`)** | `1,400,000` | `true` (`+150 CU`) | **`10,915`** | **`1,399,932 CU`** | `10,916` (`1,400,059 > 1.4M`) | **`303.2×`** |

Exact linear CU model observed across all 27 probes (`R² = 1.000000`):

- Without `SetComputeUnitLimit` (`cu_limit = 0`): `CU(N) = 13,577 + 127 × N` (capped at `400,000 CU` because a Hydra crank tx has 2 non-budget instructions: `Trigger` + `tick_work`, each contributing `200,000 CU` to Solana's default tx budget).
- With `SetComputeUnitLimit(1_400_000)`: `CU(N) = 13,727 + 127 × N` (`+150 CU` for `ComputeBudget::SetComputeUnitLimit`, capped at Solana's `1,400,000 CU` per-tx hard ceiling).

Sample binary-search trajectory (`cu_limit = 0` and `cu_limit = 1,400,000`):

| `cu_limit` | `work_iters` (`N`) | Outcome | `computeUnitsConsumed` |
| --- | --- | --- | --- |
| `0` | `100` | OK | `26,277` |
| `0` | `800` | OK | `115,177` |
| `0` | `1,600` | OK | `216,777` |
| `0` | `3,000` | OK | `394,577` |
| `0` | `3,042` | **OK (MAX)** | **`399,911`** |
| `0` | `3,043` | FAIL | `> 400,000` (rejected in cranker preflight) |
| `1,400,000` | `3,042` | OK | `400,061` (`+150 CU` for `SetComputeUnitLimit`) |
| `1,400,000` | `6,084` | OK | `786,395` |
| `1,400,000` | `9,126` | OK | `1,172,729` |
| `1,400,000` | `10,914` | OK | `1,399,805` |
| `1,400,000` | `10,915` | **OK (MAX)** | **`1,399,932`** |
| `1,400,000` | `10,916` | FAIL | `> 1,400,000` (rejected in cranker preflight) |

> **Local undelegate note (same as S-SP1):** On local `ephemeral-validator@2.0.3`, `undelegate()` executes cleanly on the ER (`Bz5GbJPL12hz...`), but L1 settlement back to local Agave `3.1.10` times out (`returnedToL1: false`) due to `ephemeral-validator@2.0.3`'s `solana-core 4.2.2` committor vs Agave `3.1.10`. This is local-validator-only and does not affect Hydra cranks or devnet settlement.

---

## 4. Per-Environment Interval Guidance (`interval_slots`)

Hydra schedules strictly in **ER slots** and advances `next_exec_slot += interval_slots` on every execution. Because local and devnet ER validators tick at different slot rates (measured here and in S-SP1 §3.4), `interval_slots` **must** be parameterized by `ms_per_slot`:

```text
interval_slots = round(target_interval_ms / ms_per_slot)
```

| Environment | ER Validator | Measured Slot Rate | `ms / slot` | `interval_slots` for `1 Hz` (`1,000 ms`) | Effective Period |
| --- | --- | --- | --- | --- | --- |
| **Local `mb-stack`** | `@magicblock-labs/ephemeral-validator@2.0.3` | `20.00 slots/s` | `50.00 ms` | **`20` slots** | `1,000.0 ms` |
| **Devnet EU / US / AS** | `devnet-{eu,us,as}.magicblock.app` | `~100.0 slots/s` | `~10.0 ms` | **`100` slots** | `~1,000 ms` |
| **Base Layer L1** (reference only) | Solana L1 | `~2.5 slots/s` | `~400 ms` | `2`–`3` slots (not used by Snatchers) | `800–1,200 ms` |

**Snatchers recommendation (`S-04` / `S-09`):**

- Pass `interval_slots` (or `ms_per_slot`) into `start_round` (derived from `game-config.json` per environment, or queried dynamically via `getRoutes().blockTimeMs` before `start_round`), and store `interval_slots` on `Room` so income accrual and timers stay consistent across localnet (`20` slots/s) and devnet (`100` slots/s).
- Set `remaining = round_duration_secs + safety_margin` (e.g. `0` infinite or `round_duration_secs + 5`) and always call `hydra_cpi::cancel` in `end_round()` to reclaim 100% of ephemeral rent back into `Room` before `commit_and_undelegate`.
- Leave `cu_limit = 0` for standard `crank_tick` (`~31k CU` for a full 13-account room, well within the `400,000 CU` 2-ix default), or set `cu_limit = 400_000`–`600_000` explicitly if `crank_tick` also invokes VRF (`invoke_signed_vrf`) and heavy room logic in the same tick.

---

## 5. Devnet Results: Pending (Wallet Unfunded)

- **Blocker:** The devnet wallet (`~/.config/solana/id.json`, pubkey `GqSCEFynPuFAugVuDhiEbcPrhQgtT1tXAgLyiKD3dnby`) holds **`0 SOL`** and a single `solana airdrop 1 --url devnet` attempt returned `Error: airdrop request failed. This can happen when the rate limit is reached.` (not retried).
- **Funding needed:** At least **`~3.2 SOL`** on devnet for the initial run (`~2.98 SOL` rent to deploy the `417.8 KB` `sp3_crank.so` binary + `~0.15 SOL` working deposit, most of which is swept back at teardown; subsequent runs require **`~0.16 SOL`**).
- **Exact ready-to-run devnet command (once funded):**

```bash
cd spikes/sp3 && pnpm run bench:devnet -- --duration 300 --out results/devnet-eu-5min-full.json
```

(Defaults to EU devnet ER `https://devnet-eu.magicblock.app` / `MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e` and auto-measures `interval_slots = 100`; pass `--er-rpc`, `--er-ws`, and `--validator` for US or AS per [`spikes/sp3/README.md`](../../spikes/sp3/README.md).)

| Metric | Devnet Value |
| --- | --- |
| Measured devnet ER slot rate / `interval_slots` | _pending devnet run (S-SP1 read-only probe: ~100 slots/s -> `100` slots)_ |
| 5-min ticks scheduled / executed / missed | _pending devnet run_ |
| Trigger slot lag (p50 / p95 / max, slots & ms) | _pending devnet run_ |
| Inter-tick jitter (p50 / p95 / max, ms) & 5-min drift | _pending devnet run_ |
| Cancellation (`crankClosed`, rent refund, stray ticks) | _pending devnet run_ |
| Max compute per tick (`cu_limit = 0` & `1,400,000`) | _pending devnet run_ |

---

## 6. Working Code Pattern (Rust + TypeScript)

### 6.1 Rust (`Cargo.toml` & Anchor `1.2.2` Program)

```toml
# Cargo.toml — pin ephemeral-rollups-sdk >= 0.20.1 (0.20.0 crank build is broken)
[dependencies]
anchor-lang = { version = "1.2.2", features = ["init-if-needed"] }
ephemeral-rollups-sdk = { version = "0.20.1", features = ["anchor", "crank"] }
hydra-api = "0.2"
```

```rust
use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::SysvarId;
use ephemeral_rollups_sdk::consts::{MAGIC_ACCOUNT_VAULT_ID, MAGIC_PROGRAM_ID};
use ephemeral_rollups_sdk::crank::hydra::{
    ephemeral as hydra_cpi, find_ephemeral_crank_pda, require_hydra_crank, CreateArgs,
};
use ephemeral_rollups_sdk::ephemeral_accounts::rent as ephemeral_rent;
use hydra_api::instruction::{SchedMeta, ScheduledIx};
use hydra_api::state::{crank_account_size, region_len_for};

// 1. Pre-fund sponsor PDA (Room) on L1 before delegation:
let crank_rent = ephemeral_rent(
    crank_account_size(region_len_for(num_metas, ix_data_len)) as u32,
);
// Transfer `Rent::minimum_balance(room.data_len()) + crank_rent - room.lamports()` into Room.

// 2. Schedule crank on ER (set authority = room_pda so cancel refunds rent back to Room):
let (expected_crank, _) = find_ephemeral_crank_pda(&room_key.to_bytes(), &seed);
require_keys_eq!(
    ctx.accounts.crank.key(),
    Pubkey::new_from_array(expected_crank.to_bytes()),
    ErrorCode::ConstraintSeeds
);
// Rules: no signer metas, omit crank PDA, include Instructions sysvar readonly.
let metas = [
    SchedMeta::writable(room_key.to_bytes()),
    SchedMeta::readonly(Instructions::id().to_bytes()),
    // ...additional writable Base / PlayerState PDAs (up to 25 extra on legacy tx)
];
let ix_data = anchor_lang::InstructionData::data(&crate::instruction::CrankTick {});

hydra_cpi::create(
    &ctx.accounts.room.to_account_info(),
    &ctx.accounts.crank.to_account_info(),
    &ctx.accounts.vault.to_account_info(),         // MAGIC_ACCOUNT_VAULT_ID
    &ctx.accounts.magic_program.to_account_info(), // MAGIC_PROGRAM_ID
    &CreateArgs {
        seed,
        authority: room_key.to_bytes(), // Room PDA is both sponsor and cancel authority
        start_slot: Clock::get()?.slot + interval_slots,
        interval_slots,                 // 20 local @ 50ms/slot; 100 devnet @ 10ms/slot
        remaining: 0,                   // 0 = infinite until cancelled
        priority_tip: 0,
        cu_limit: 0,                    // 0 = 400k 2-ix default; up to 1_400_000
        scheduled: &[ScheduledIx {
            program_id: crate::ID.to_bytes(),
            metas: &metas,
            data: &ix_data,
        }],
    },
    &[room_signer_seeds],
)?;
ctx.accounts.room.crank = ctx.accounts.crank.key();

// 3. Authenticate crank_tick on ER (rejects direct calls with IncorrectAuthority):
pub fn crank_tick(ctx: Context<CrankTick>) -> Result<()> {
    require_hydra_crank(
        &ctx.accounts.instructions_sysvar.to_account_info(),
        &ctx.accounts.room.crank,
        0, // 0-based index of this instruction in CreateArgs::scheduled
    )?;
    // ...settle income, conveyor spawns, lock timers, round bell
    Ok(())
}

// 4. Cancel crank in end_round on ER (refunds 100% of ephemeral rent back to Room):
let room_info = ctx.accounts.room.to_account_info();
hydra_cpi::cancel(
    &room_info,                                    // authority (writable signer -> receives rent)
    &ctx.accounts.crank.to_account_info(),         // crank PDA (writable)
    &room_info,                                    // recipient (receives any crank lamports)
    &ctx.accounts.vault.to_account_info(),         // MAGIC_ACCOUNT_VAULT_ID
    &ctx.accounts.magic_program.to_account_info(), // MAGIC_PROGRAM_ID
    &[room_signer_seeds],
)?;
ctx.accounts.room.crank = Pubkey::default();
```

### 6.2 TypeScript Client (`@coral-xyz/anchor 0.32.1` + `@magicblock-labs/ephemeral-rollups-sdk 0.20.1`)

```ts
import crypto from "node:crypto";
import { BN } from "@coral-xyz/anchor";
import {
  EPHEMERAL_VAULT_ID,
  MAGIC_PROGRAM_ID,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { PublicKey } from "@solana/web3.js";

// IMPORTANT: SDK's `HYDRA_PROGRAM_ID` is base-layer (`Hydra17...`).
// Ephemeral cranks MUST use the ephemeral Hydra program ID:
const HYDRA_EPHEMERAL_PROGRAM_ID = new PublicKey(
  "eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf",
);

const seed = crypto.randomBytes(32);
const [crankPda] = PublicKey.findProgramAddressSync(
  [Buffer.from("crank"), sponsorPda.toBuffer(), seed],
  HYDRA_EPHEMERAL_PROGRAM_ID,
);

// Schedule 1 Hz infinite crank on ER (intervalSlots = 20 local, 100 devnet)
await erProgram.methods
  .scheduleTick({
    seed: Array.from(seed),
    intervalSlots: new BN(intervalSlots),
    iterations: new BN(0), // 0 = infinite
    cuLimit: 0, // or up to 1_400_000
    workIters: 36,
    useWorkIx: true,
  })
  .accounts({
    payer: authority.publicKey,
    counter: sponsorPda,
    crank: crankPda,
    vault: EPHEMERAL_VAULT_ID,
    magicProgram: MAGIC_PROGRAM_ID,
    hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
  })
  .remainingAccounts(
    simBasePdas.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
  )
  .rpc();

// Cancel crank on ER (closes crank & refunds ephemeral rent back to sponsorPda)
await erProgram.methods
  .cancelCrank()
  .accounts({
    payer: authority.publicKey,
    counter: sponsorPda,
    crank: crankPda,
    vault: EPHEMERAL_VAULT_ID,
    magicProgram: MAGIC_PROGRAM_ID,
    hydraProgram: HYDRA_EPHEMERAL_PROGRAM_ID,
  })
  .rpc();
```
