# MagicBlock Reference & Compatibility Guide

Technical reference for the 7 unmodified MagicBlock templates copied into [`reference/`](../reference/README.md) from [`magicblock-labs/magicblock-examples`](https://github.com/magicblock-labs/magicblock-examples) at commit `788f335995f744d69cb31c773ce261b9649957a4`.

Every Snatchers program and SDK integration should check this document against the pinned Snatchers toolchain (`anchor-lang = "1.2.2"`, Anchor CLI `1.2.2`, Rust `1.89.0`, Agave `3.1.10`, platform-tools `v1.52`, SBPF `v0`).

---

## 1. Snatchers Toolchain & SDK Line Compatibility

| Component | Snatchers Pin | Upstream Templates | Compatibility Flag |
| --- | --- | --- | --- |
| Rust toolchain | `1.89.0` (`rust-toolchain.toml`) | `1.89.0` (programs); `+stable` for MagicSVM tests | Compatible for SBPF builds (`v1.52` / `v0`). |
| Solana CLI (Agave) | `3.1.10` (`Anchor.toml`) | `3.1.9` documented in template READMEs | Compatible when targeting `--tools-version v1.52 --arch v0` on Anchor `1.2.2`. |
| Anchor CLI / `anchor-lang` | `1.2.2` | `1.0.2` (exact `=1.0.2` in `gachapon` & `sealed-auction`; `1.0.2` in the rest) | SDK `0.18.2` (`anchor` feature, `anchor-lang ^1.0`) accepts `1.2.2` by semver; upstream only locks `1.0.2`, and S-01 compiled it with `1.2.2` in a scratch copy. SDK `0.20.1+` requires `anchor-lang >= 1.2.2` and passes upstream CI with it. **Snatchers uses `ephemeral-rollups-sdk >= 0.20.1`.** |
| Rust `ephemeral-rollups-sdk` | **`0.20.1+`** (2.x line) | `0.16.2` (5 templates), `0.18.0` git rev `6e13c390` (`crank-counter`), none (`gachapon`) | **Do NOT use `0.16.2` or `0.20.0` in Snatchers.** See SDK line breakdown below. |
| TS `@magicblock-labs/ephemeral-rollups-sdk` | **`0.18.2` or `0.20.1+`** | `0.14.3` (`session-keys`, `rock-paper-scissor`), `0.16.2`/`0.17.3` (`gasless-starter`) | **Critical:** As of 21 Dec 2026 (live `getVersion`), every public ER runs validator 2.x: devnet EU `2.2.0`, the other devnet ERs and all mainnet ERs `2.1.3`. The MagicBlock Quickstart still says the non-US validators run `1.1.1`; that page is out of date (MagicBlock's dev skill, 14 Dec 2026: "Every public ER now runs validator 2.x"). TS SDK `0.17.x` and earlier throw in `GetCommitmentSignature` on 2.x commit receipt logs (`ScheduledCommitSent signature not found`). Pin `0.18.2` or `0.20.1+`. |
| TS `@coral-xyz/anchor` | `0.32.1` (client) | `^0.30.1` (`session-keys`), `0.32.1` (`gasless-starter`, `rock-paper-scissor`) | Keep TS client on `0.32.1` (IDL-compatible with Anchor 1.x programs). |

### `ephemeral-rollups-sdk` Version Lines (`0.18.x` vs `0.20.x`)

- **`0.16.2`** (used by 5 of the 7 templates): legacy pre-0.17 API (e.g., `create_request_scoped_randomness_ix` naming, pre-Hydra `crank`, older `anchor-lang 1.0.2`). Not recommended for new `anchor-lang 1.2.2` code.
- **`0.18.x` (`0.18.2` current; npm dist-tag `legacy`)**: backwards-compatible line supporting both validator `1.x` and `2.x`, and Anchor `^1.0` by semver (upstream lockfile uses `1.0.2`) or `>=0.28,<1.0` via `anchor-compat`. Includes `require_hydra_crank` (`0.18.1+`), compile-time VRF identity (`0.18.2`), and `create_request_randomness_ix_const`.
- **`0.20.x` (`0.20.1` current; crates.io & npm `latest`)**: validator `2.x`-only line requiring `anchor-lang >= 1.2.2` (matches Snatchers!) and `magicblock-magic-program-api 2.0.0`, with `anchor-compat` removed.
  - **Avoid `0.20.0`**: Rust `#[vrf]` fails to compile (`E0433: cannot find slot_hashes in sysvar` under `anchor-lang 1.2.2`) and the Rust `crank` feature build is broken. **Pin `>= 0.20.1`.**
  - **Note on `anchor-lang = "=1.0.2"`**: exact `=1.0.2` pins (like `gachapon` and `sealed-auction`) fail Cargo resolution against SDK `0.20.x`; Snatchers is already on `1.2.2`.
- **Other crate compatibility flags for Snatchers (`anchor-lang 1.2.2` / Rust `1.89.0`)**:
  - `session-keys = "3.1.1"` (`reference/session-keys/`): built against `anchor-lang 1.0.2`. Verify crate resolution/compilation alongside `anchor-lang 1.2.2` during the Session Keys spike.
  - `mpl-core = "=0.12.1"` (`reference/gachapon/`): built against `anchor-lang =1.0.2`. Verify compatibility with `anchor-lang 1.2.2` (which pulls newer `solana-*` crates) before wiring `cash_out` / Core NFT minting.
  - `hydra-api = "0.2"` (`0.2.2` locked in `reference/crank-counter/`): pairs with `ephemeral-rollups-sdk` `crank` feature (`0.18.1+` or `0.20.1+`).
  - `tests-magicsvm-rs/` in all 7 templates: each manifest references `test-utils = { path = "../../../test-utils/rust" }` (or `../../test-utils/rust` in `gachapon`) from the upstream monorepo, and requires `cargo +stable test` (Rust newer than `1.89.0`).

---

## 2. Template Inventory & Build Matrix

All 7 templates were tested unmodified in WSL (`Ubuntu-24.04`, Agave `3.1.10`, Rust `1.89.0` + `1.89.0-sbpf-solana-v1.52`, Anchor CLI `1.2.2` and `1.0.2` via AVM). No `target/` directories are committed inside `reference/`.

| Template | Local Path | `Anchor.toml` / `anchor-lang` | `ephemeral-rollups-sdk` (Rust / TS) | Extra Crates / Packages | Target ER Endpoint / Validator | Build Result |
| --- | --- | --- | --- | --- | --- | --- |
| Crank Counter | `reference/crank-counter/anchor/` | `1.0.2` / `1.0.2` | `0.18.0` (git rev `6e13c390`, `["anchor", "crank"]`) / — | `hydra-api = "0.2"` (`0.2.2`) | Devnet cluster (validator passed via `remaining_accounts[0]`) | **OK** (`anchor build --ignore-keys` via Anchor `1.0.2`, 195s -> `crank_counter.so` + IDL) |
| Session Keys | `reference/session-keys/anchor/` | `1.0.2` / `1.0.2` | `0.16.2` (`["anchor"]`) / `0.14.3` | `session-keys = "3.1.1"`; `@magicblock-labs/gum-sdk ^3.0.10`, `@coral-xyz/anchor ^0.30.1` | `https://devnet-as.magicblock.app` (localnet validator `mAGicPQY...`) | **OK** (`anchor build --ignore-keys` via Anchor `1.0.2`, 179s -> `anchor_counter_session.so` + IDL) |
| Magic Actions | `reference/magic-actions/anchor/` | `1.0.2` / `1.0.2` | `0.16.2` (`["anchor"]`) / — | — | `https://rpc.magicblock.app/devnet` (validator via `remaining_accounts[0]`) | **OK** (`anchor build --ignore-keys` via Anchor `1.0.2`, 169s -> `magic_actions.so` + IDL) |
| Gachapon | `reference/gachapon/` | `1.0.2` / `=1.0.2` | None (raw VRF CPI) / None | `mpl-core = "=0.12.1"`; Next.js `16.2.7`, `@solana/web3.js ^1.98.4` | Base layer only: `https://rpc.magicblock.app/devnet` (no ER validator) | **OK** (`anchor build --ignore-keys` via Anchor `1.0.2`, 127s -> `gachapon_example.so` + IDL) |
| Gasless Starter | `reference/gasless-starter/anchor/` | `1.0.2` / `1.0.2` | `0.16.2` (`["anchor"]`) / root `0.16.2`, app `0.17.3` | `anchor-spl = "1.0.2"`; `@coral-xyz/anchor 0.32.1`, `@solana/spl-token ^0.4.14` | `https://devnet-as.magicblock.app` / `MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57` | **OK** (`anchor build --ignore-keys` via Anchor `1.0.2`, 195s -> `tip_jar.so` + IDL) |
| Rock Paper Scissor | `reference/rock-paper-scissor/anchor/` | unpinned / `1.0.2` | `0.16.2` (`["anchor", "access-control"]`) / `0.14.3` | `@coral-xyz/anchor 0.32.1`, `tweetnacl ^1.0.3` | TEE: `https://devnet-tee.magicblock.app` (`wss://...`) / `MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo` | **OK** (`anchor-1.2.2 build --ignore-keys --tools-version v1.52 --arch v0` -> `anchor_rock_paper_scissor.so` + IDL) |
| Sealed Auction | `reference/sealed-auction/anchor/` | `1.0.2` / `=1.0.2` | `0.16.2` (`["anchor", "access-control"]`) / — | `anchor-spl = "=1.0.2"` | Devnet cluster (PER + eSPL; validator passed via `Option<UncheckedAccount>`) | **OK** (`anchor build --ignore-keys` via Anchor `1.0.2`, 220s -> `sealed_auction.so` + IDL) |

### Build Notes on Anchor CLI `1.2.2` vs Template `Anchor.toml` (`1.0.2`)

- Six templates pin `[toolchain] anchor_version = "1.0.2"` in `Anchor.toml` (only `reference/rock-paper-scissor/anchor/Anchor.toml` omits `[toolchain]`).
- Running `anchor build --ignore-keys --tools-version v1.52 --arch v0` fails on the `1.0.2`-pinned templates for two reasons:
  1. If `anchor-cli 1.0.2` is not installed in AVM, AVM rejects the run (`Error: anchor-cli 1.0.2 ... is not installed`).
  2. Once `anchor-cli 1.0.2` is active, `anchor-1.0.2 build` does not accept `--tools-version` as a top-level flag (that flag was introduced in newer Anchor CLI); templates instead run `anchor build --ignore-keys` (see each template's `package.json`), which delegates directly to Agave `3.1.10`'s default `cargo build-sbf` (platform-tools `v1.52`, SBPF `v0`).
- All 7 programs compile cleanly to `.so` + Anchor IDL JSON unmodified when built with their respective Anchor CLI (`1.0.2` via `anchor build --ignore-keys` for the 6 `1.0.2`-pinned templates; `1.2.2` via `anchor-1.2.2 build --ignore-keys --tools-version v1.52 --arch v0` for `rock-paper-scissor`). Global AVM remains on `1.2.2` for Snatchers.

---

## 3. Devnet Endpoints, Router URLs & Program IDs

### Endpoints (from templates & MagicBlock docs)

| Purpose | Devnet URL | Mainnet URL | Template Citation |
| --- | --- | --- | --- |
| Base-layer Solana RPC | `https://rpc.magicblock.app/devnet` | `https://rpc.magicblock.app/mainnet` | `reference/magic-actions/anchor/Anchor.toml:18`, `reference/gachapon/app/lib/gachapon-devnet.ts:12`, `reference/gasless-starter/anchor/app/src/lib/config.ts:5`, `reference/rock-paper-scissor/anchor/app/src/lib/config.ts:11`, `reference/session-keys/anchor/app/src/components/Wallet.tsx:28` |
| Magic Router RPC / WS | `https://devnet-router.magicblock.app/` (`wss://devnet-router.magicblock.app/`) | `https://router.magicblock.app/` | MagicBlock router (call `getDelegationStatus` to obtain `result.fqdn` for delegated accounts; do not use router URL directly for WS `accountSubscribe` — see comment in `reference/session-keys/anchor/app/src/App.tsx:29`) |
| Regional ER (Asia) | `https://devnet-as.magicblock.app` (`wss://devnet-as.magicblock.app`) | `https://as.magicblock.app` | `reference/gasless-starter/anchor/app/src/lib/config.ts:6`, `reference/session-keys/anchor/app/src/App.tsx:30`, `reference/gachapon/README.md:36` |
| Regional ER (US / EU) | `https://devnet-us.magicblock.app`, `https://devnet-eu.magicblock.app` | `https://us.magicblock.app`, `https://eu.magicblock.app` | `reference/gachapon/README.md:36` (US), [MagicBlock Quickstart](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/how-to-guide/quickstart) (EU) |
| Private ER (TEE) RPC / WS | `https://devnet-tee.magicblock.app` (`wss://devnet-tee.magicblock.app`) | `https://mainnet-tee.magicblock.app` (`wss://mainnet-tee.magicblock.app`) | `reference/rock-paper-scissor/anchor/app/src/lib/config.ts:12-15`, `reference/rock-paper-scissor/anchor/README.md:135-139` |
| Hosted Payments API | `https://payments.magicblock.app` (`cluster: "devnet"`) | `https://payments.magicblock.app` (`cluster: "mainnet"`) | `reference/gasless-starter/anchor/app/src/lib/config.ts:14-15` |
| Service Status API | `https://status.magicblock.app/api/services` | `https://status.magicblock.app/api/services` | Live health check per region/service (`er`, `rpc_router`, `vrf_oracle`, `pricing_oracle`) |

### Validator Identity Pubkeys (Devnet / Localnet)

| Validator | Pubkey | Template Citation |
| --- | --- | --- |
| Devnet Asia ER (`devnet-as.magicblock.app`) | `MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57` | `reference/gasless-starter/anchor/app/src/lib/config.ts:7-9`, `reference/gasless-starter/anchor/scripts/create-jar.ts:28` |
| Devnet TEE ER (`devnet-tee.magicblock.app`) | `MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo` | `reference/rock-paper-scissor/anchor/app/src/lib/config.ts:18-20`, `reference/rock-paper-scissor/anchor/README.md:137` |
| Localnet ER Validator | `mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev` | `reference/session-keys/anchor/app/src/App.tsx:630`, `reference/rock-paper-scissor/anchor/app/.env.example` |

### Program IDs & VRF Queues

Prefer constants from `ephemeral_rollups_sdk::consts` / `ephemeral_rollups_sdk::vrf::consts` over hardcoding.

| Program / Account | Address | Template Citation |
| --- | --- | --- |
| Delegation Program | `DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh` | `reference/sealed-auction/anchor/programs/sealed-auction/src/lib.rs:35`, `reference/gasless-starter/anchor/app/src/idl/tip_jar.json:401`, `reference/session-keys/anchor/app/src/idl/anchor_counter_session.json:242` |
| Magic Program | `Magic11111111111111111111111111111111111111` | `reference/rock-paper-scissor/anchor/app/src/idl/anchor_rock_paper_scissor.json:353`, `reference/gasless-starter/anchor/app/src/idl/tip_jar.json:65` |
| Magic Account Program (validator 2.x, SDK `0.20.x`) | `EphSystem1111111111111111111111111111111111` | [SDK 0.20.1 migration notes](https://github.com/magicblock-labs/ephemeral-rollups-sdk/releases/tag/v0.20.1#magic-account-program-migration) (not used by the templates) |
| Magic Context | `MagicContext1111111111111111111111111111111` | `reference/rock-paper-scissor/anchor/app/src/idl/anchor_rock_paper_scissor.json:829`, `reference/gasless-starter/anchor/app/src/idl/tip_jar.json:70` |
| Ephemeral Vault (`EPHEMERAL_VAULT_ID`) | `MagicVau1t999999999999999999999999999999999` | `reference/rock-paper-scissor/anchor/app/src/lib/config.ts:21-23` |
| Permission Program (PER) | `ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1` | `reference/rock-paper-scissor/anchor/app/src/idl/anchor_rock_paper_scissor.json:592` |
| Session Key Program | `KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5` | `session_keys::ID` used in `reference/session-keys/anchor/tests-magicsvm-rs/tests/magicsvm.rs:50` |
| VRF Program | `Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz` | `reference/gachapon/programs/gachapon-example/src/lib.rs:22`, `reference/gachapon/app/lib/gachapon-devnet.ts:21-23` |
| VRF Base-Layer Queue (`DEFAULT_QUEUE`) | `Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh` | `reference/gachapon/programs/gachapon-example/src/lib.rs:23`, `reference/gachapon/README.md:31` |
| VRF ER Queue (`DEFAULT_EPHEMERAL_QUEUE`) | `5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc` | MagicBlock VRF docs (required when requesting VRF from inside an ER, e.g., Snatchers `crank_tick`) |
| Ephemeral SPL Token Program | `SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2` | `reference/sealed-auction/anchor/programs/sealed-auction/src/lib.rs:33-34` |
| Hydra Ephemeral Crank Program | `eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf` | `hydra_api::ephemeral::ID` in `reference/crank-counter/anchor/programs/crank-counter/src/lib.rs:240` |
| Metaplex Core Program | `CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d` | `reference/gachapon/programs/gachapon-example/src/lib.rs:21`, `reference/gachapon/app/lib/gachapon-devnet.ts:18-20` |

---

## 4. Pattern-by-Pattern Code References

### 4.1 Core ER Lifecycle: Delegate, Commit, Undelegate

All ER-enabled programs follow three rules (see `reference/crank-counter/anchor/programs/crank-counter/src/lib.rs:29-30,133-156,187-214`, `reference/session-keys/anchor/programs/anchor-counter-session/src/lib.rs:12-13,43-145`, `reference/gasless-starter/anchor/programs/tip-jar/src/lib.rs:18-19,40-52,98-119`):

1. **Program attribute**: place `#[ephemeral]` immediately **before** `#[program]` (injects `process_undelegation` callback and `FoldableIntentBuilder` trait).
2. **Delegate (L1)**:
   - Context uses `#[delegate]` with `#[account(mut, del)]` on an `UncheckedAccount<'info>` (never `Account<'info, T>` — SDK `0.17.1+` rejects typed `Account<>` on `del` fields to avoid `ExternalAccountDataModified` on write-back after ownership moves to the Delegation Program).
   - Handler calls the generated `ctx.accounts.delegate_<field_name>(&payer, &[seeds...], DelegateConfig { validator, ..Default::default() })?`.
   - Pinning a validator: either read `ctx.remaining_accounts.first().map(|acc| acc.key())` (`reference/crank-counter/anchor/programs/crank-counter/src/lib.rs:139`), pass `Option<UncheckedAccount>` (`reference/rock-paper-scissor/anchor/programs/anchor-rock-paper-scissor/src/lib.rs:526,816`), or enforce a validator stored in state at creation (`reference/gasless-starter/anchor/programs/tip-jar/src/lib.rs:40-50`).
3. **Commit & Commit+Undelegate (ER)**:
   - Context uses `#[commit]`, which injects `magic_context` (`MagicContext111...`) and `magic_program` (`Magic111...`).
   - Handler uses `MagicIntentBundleBuilder` (do **not** use deprecated free functions `commit_accounts` / `commit_and_undelegate_accounts`):
     ```rust
     MagicIntentBundleBuilder::new(
         ctx.accounts.payer.to_account_info(),
         ctx.accounts.magic_context.to_account_info(),
         ctx.accounts.magic_program.to_account_info(),
     )
     .commit(&[ctx.accounts.counter.to_account_info()]) // or .commit_and_undelegate(&[...])
     .build_and_invoke()?;
     ```
   - **Critical when mutating and committing in the same instruction**: explicitly call `account.exit(&crate::ID)?` to flush serialized Anchor changes before `MagicIntentBundleBuilder` invokes the Magic Program CPI (`reference/session-keys/anchor/programs/anchor-counter-session/src/lib.rs:115,136`; `reference/rock-paper-scissor/anchor/programs/anchor-rock-paper-scissor/src/lib.rs:289`).
   - **Multi-account batch**: pass all accounts in one slice to `.commit(&[...])` or `.commit_and_undelegate(&[...])`, as in `undelegate_all` (`reference/rock-paper-scissor/anchor/programs/anchor-rock-paper-scissor/src/lib.rs:426-436`). Useful for Snatchers `deposit()` committing both `Base` accounts and `end_round()` undelegating all room accounts.
   - **Operational limits on validator 2.x**: plain commits without a fee vault cap at 10 commits per delegation session (commit 11 fails `0xA0000000`, while `commit_and_undelegate` remains allowed); accounts larger than `10,240` bytes cannot be committed. For Snatchers, verify expected steals-per-round commit count vs fee-vault sponsorship in Spike P0.

---

### 4.2 Crank Scheduling (Hydra Cranks)

**Source:** `reference/crank-counter/anchor/programs/crank-counter/src/lib.rs` (and MagicSVM test `reference/crank-counter/anchor/tests-magicsvm-rs/tests/magicsvm.rs`).

MagicBlock deprecated legacy Magic Program cranks (`ScheduleTask` / `crank_signer_pda`). `crank-counter` demonstrates the current **Hydra ephemeral crank** pattern:

1. **Pre-fund sponsor PDA on L1 (`initialize`, L35-54)**:
   - Compute ephemeral rent for the crank account using `ephemeral_rollups_sdk::ephemeral_accounts::rent(crank_account_size(region_len_for(metas.len(), data.len())) as u32)` (L173-175) and transfer the shortfall into the PDA that will sponsor the crank on ER (`counter` in the template; `Room` in Snatchers).
2. **Schedule crank on ER (`schedule_increment`, L86-129)**:
   - Derive and verify the crank PDA: `find_ephemeral_crank_pda(&sponsor.key().to_bytes(), &seed)` (L91-97).
   - Build scheduled instruction metadata with `hydra_api::instruction::{SchedMeta, ScheduledIx}` (L162-170). **Rules**: no signers allowed in `metas`, do not include the crank PDA itself, and include `SchedMeta::readonly(Instructions::id().to_bytes())` so the handler can authenticate the caller.
   - Call `ephemeral_rollups_sdk::crank::hydra::ephemeral::create(&sponsor, &crank, &vault, &magic_program, &CreateArgs { seed, authority, start_slot: Clock::get()?.slot + interval_slots, interval_slots, remaining, priority_tip: 0, cu_limit: 0, scheduled: &[...] }, &[sponsor_seeds])?` (L101-124).
   - Store the crank pubkey in state (`counter.crank = ctx.accounts.crank.key()`, L127).
   - Required accounts (`ScheduleIncrement`, L224-242): `payer`, delegated `sponsor` PDA (`mut`), `crank` (`mut`), `vault` (`EPHEMERAL_VAULT_ID`, `mut`), `magic_program` (`MAGIC_PROGRAM_ID`), `hydra_program` (`hydra_api::ephemeral::ID`).
3. **Authenticate scheduled handler (`increment`, L64-81)**:
   - Pass the Solana Instructions sysvar (`#[account(address = Instructions::id())] pub instructions_sysvar: UncheckedAccount<'info>`, L202-203).
   - Call `require_hydra_crank(&ctx.accounts.instructions_sysvar.to_account_info(), &ctx.accounts.counter.crank, 0)?` (L68-72), where `0` is the fixed 0-based index in `scheduled`. Direct calls fail with `IncorrectAuthority`.
4. **Snatchers note**:
   - In `crank-counter`, `ephemeral-rollups-sdk` is pinned to a git rev (`6e13c390`, `0.18.0`). In Snatchers (`anchor-lang 1.2.2`), use crates.io `ephemeral-rollups-sdk = { version = "0.20.1", features = ["anchor", "crank", ...] }` + `hydra-api = "0.2"` (do **not** use `0.20.0`, whose `crank` feature fails to build).
   - Because `start_slot = Clock::get()?.slot + interval_slots` and Hydra advances `next_exec_slot` by `interval_slots` per execution, tune `interval_slots` after measuring ER slot time in Spike S-SP1.

---

### 4.3 Session Keys (`SessionTokenV2`)

**Source:** `reference/session-keys/anchor/programs/anchor-counter-session/src/lib.rs` (program) and `reference/session-keys/anchor/app/src/App.tsx` (client).

1. **Program macros & accounts (`lib.rs`)**:
   - Import `use session_keys::{session_auth_or, Session, SessionError, SessionTokenV2};` (L6).
   - Annotate instruction handlers with:
     ```rust
     #[session_auth_or(
         ctx.accounts.counter.authority.key() == ctx.accounts.payer.key(),
         SessionError::InvalidToken
     )]
     ```
     (L27-30, L75-78, L91-94, L107-110, L127-130).
   - Derive `Session` on the accounts struct (`#[derive(Accounts, Session)]`) and bind `session_token`:
     ```rust
     #[session(
         signer = payer,
         authority = counter.authority.key()
     )]
     pub session_token: Option<Account<'info, SessionTokenV2>>,
     ```
     (L172-202).
   - **Gotcha for `#[delegate]`**: because `#[account(mut, del)]` requires `UncheckedAccount`, `#[session_auth_or]` cannot read `.authority` at constraint time; `delegate` deserializes the PDA manually and checks `authority == payer || session_token.authority == authority` in the handler (L43-60).
2. **Client creation, usage & revocation (`App.tsx`)**:
   - Uses `SessionTokenManager` from `@magicblock-labs/gum-sdk` (`^3.0.10`, L19, L187).
   - **Always use V2** (`SessionTokenV2`, seed `"session_token_v2"`, `createSessionV2`, `revokeSessionV2`). V1 and V2 do not interoperate (`AccountDiscriminatorMismatch`), and anyone can revoke an active V1 token without the authority's signature.
   - PDA derivation (L188-196; also `reference/session-keys/anchor/tests-magicsvm-rs/tests/magicsvm.rs:80-91`):
     `[b"session_token_v2", target_program, session_signer, authority]` under `session_keys::ID` (`KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5`).
   - Create session on L1 (L483-524): `sessionTokenManager.program.methods.createSessionV2(topUp, validUntilBN, topUpLamportsBN).accounts({ targetProgram, sessionSigner, feePayer, authority })`, signed by **both** `tempKeypair` and the user wallet.
   - Rotate nonce/keypair when recreating a session to avoid `"Allocate: account already in use"` on freshly drained PDAs (L141-159, L460-481).
   - Pass `sessionToken: COUNTER_PROGRAM` (the program's own ID) as Anchor's `None` placeholder when calling without a session token (L342, L621, L729).
   - Revoke on L1 (L784-789): `sessionTokenManager.program.methods.revokeSessionV2().accounts({ sessionToken })`.
3. **Snatchers note**:
   - The session token account lives on L1 and is read by ER transactions; keep privileged L1 operations (`cash_out`, marketplace listings) wallet-only and scope session keys to ER gameplay instructions (`move`, `buy`, `place`, `grab`, `deposit`, `tag`, `drop`, `lock_door`, `buy_insurance`, `sell_to_bank`).
   - Template client pins `@magicblock-labs/ephemeral-rollups-sdk: 0.14.3` and `@coral-xyz/anchor: ^0.30.1` — upgrade those in Snatchers `packages/sdk`.

---

### 4.4 Magic Actions (Post-Commit L1 Actions)

**Source:** `reference/magic-actions/anchor/programs/magic-actions/src/lib.rs` (and MagicSVM test `reference/magic-actions/anchor/tests-magicsvm-rs/tests/magicsvm.rs`).

1. **Attach a post-commit action on ER (`commit_and_update_leaderboard`, L78-112)**:
   - Encode the L1 target instruction data: `anchor_lang::InstructionData::data(&crate::instruction::UpdateLeaderboard {})` (L80-81).
   - Wrap in `ActionArgs::new(instruction_data)` (uses default escrow index `ACTION_ESCROW_INDEX = 255`, L13, L82).
   - List **only** the handler's own accounts in `Vec<ShortAccountMeta>` (L83-92); do **not** include `source_program`, `escrow_auth`, or `escrow` (the Delegation Program appends those automatically).
   - Construct `CallHandler` (L93-100):
     ```rust
     let action = CallHandler {
         destination_program: crate::ID,
         accounts: action_accounts,
         args: action_args,
         escrow_authority: ctx.accounts.payer.to_account_info(),
         compute_units: 200_000,
     };
     ```
   - Attach to commit (or `commit_and_undelegate`) via `MagicIntentBundleBuilder` (L102-109):
     ```rust
     MagicIntentBundleBuilder::new(payer, magic_context, magic_program)
         .commit(&[counter])
         .add_post_commit_actions([action])
         .build_and_invoke()?;
     ```
2. **Action handler on L1 (`update_leaderboard`, L37-52; `UpdateLeaderboard`, L136-164)**:
   - Annotate the accounts context with `#[action]` (L136).
   - Deserialize any still-delegated accounts manually from `UncheckedAccount` (L39-41, L141-144) because their L1 owner is the Delegation Program until undelegated.
   - **Authenticate the post-commit call path** (L145-163): `#[action]` does **not** authenticate callers on its own! Verify:
     - `source_program`: `#[account(address = crate::ID)]` (passed by DLP `CallHandlerV2` before `escrow_auth`).
     - `escrow_auth`: payer/authority identity (constrain to expected authority for privileged actions).
     - `escrow`: `#[account(signer, address = ephemeral_rollups_sdk::pda::ephemeral_balance_pda_from_payer(&escrow_auth.key(), ACTION_ESCROW_INDEX))]` — only the Delegation Program can sign for this PDA, proving the handler was invoked via a real post-commit action.
3. **Failure semantics & Snatchers `cash_out` note**:
   - The escrow PDA (`[b"balance", escrow_auth, 255]`) must be pre-funded on L1 to cover any rent created by the action (e.g., Metaplex Core asset creation during Snatchers `cash_out`).
   - If a BaseAction fails during L1 settlement, the committor strips all BaseActions in that `TransactionStrategy` and retries the commit alone; therefore ER scheduling success does **not** prove the Core NFT minted — the client must observe L1 state and provide a retry/reconciliation path.

---

### 4.5 VRF Request + Callback & Metaplex Core NFT Mint (`gachapon`)

**Source:** `reference/gachapon/programs/gachapon-example/src/lib.rs` (program) and `reference/gachapon/app/lib/gachapon-devnet.ts` (client).

#### Metaplex Core NFT Mint Pattern (reusable for Snatchers `cash_out`)

- In `settle_pull` (L250-302), the program mints a deterministic Core asset PDA (`[b"asset", machine, player, pull_id]`) using `mpl_core::instructions::CreateV2CpiBuilder`:
  - `payer`: funded `treasury` PDA (signed with `treasury_seeds`)
  - `asset`: deterministic `asset` PDA (signed with `asset_seeds`)
  - `authority` & `update_authority`: `update_authority` PDA (signed with `update_authority_seeds`)
  - `owner`: `player`
  - `plugins`: attaches onchain `Plugin::Attributes(Attributes { attribute_list })` with `PluginAuthority::UpdateAuthority` (L272-301) — directly maps to Snatchers creature attributes (`species`, `rarity`, `mutation`, `steal_count`, `original_buyer`).
- Client Core asset decoding without external Umi dependencies is demonstrated in `reference/gachapon/app/lib/gachapon-devnet.ts:374-404,478-520`.

#### VRF Request + Callback Pattern — **CRITICAL CAVEAT FOR SNATCHERS**

- **What `reference/gachapon/` does (L102-214, L441-483, L565-622)**:
  - Runs strictly on **L1 (base layer)** without `ephemeral-rollups-sdk`.
  - Manually serializes a raw `RequestRandomness` instruction (discriminator `[3, 0, 0, 0, 0, 0, 0, 0]`, L587) targeting `VRF_PROGRAM_ID` (`Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz`) and L1 queue `DEFAULT_VRF_QUEUE` (`Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh`), signed by PDA `[b"identity"]`.
  - Authenticates `consume_pull` by checking `#[account(address = VRF_PROGRAM_IDENTITY)] pub vrf_program_identity: Signer<'info>` against the **deprecated legacy global identity** `9irBy75QS2BN81FUgXuHcjqceJJRuc9oDkAe8TKVvvAw` (L24, L444-445).
- **What Snatchers MUST do instead** (on `anchor-lang 1.2.2` + `ephemeral-rollups-sdk = { version = "0.20.1", features = ["anchor", "vrf"] }`):
  1. Do **not** copy the raw legacy VRF CPI or hardcoded `9irBy75QS2BN81FUgXuHcjqceJJRuc9oDkAe8TKVvvAw` check from `gachapon`.
  2. Annotate the VRF request context with `#[vrf]` and the callback context with `#[vrf_callback]` (from `ephemeral_rollups_sdk::anchor::{vrf, vrf_callback}`).
  3. Build the request with compile-time requester identity:
     ```rust
     use ephemeral_rollups_sdk::vrf::{
         consts::{program_identity_pubkey, DEFAULT_EPHEMERAL_QUEUE},
         instructions::{create_request_randomness_ix_const, RequestRandomnessParams},
         types::SerializableAccountMeta,
     };
     const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);
     ```
     Use `DEFAULT_EPHEMERAL_QUEUE` (`5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc`) because Snatchers requests VRF from inside the ER (`start_round` / `crank_tick`), and invoke via `ctx.accounts.invoke_signed_vrf(&payer, &ix)?`.
  4. Pin `ephemeral-rollups-sdk >= 0.20.1` (`0.20.0` fails to compile `#[vrf]` with `E0433: cannot find slot_hashes in sysvar`).

---

### 4.6 Gasless Starter (Payments API + 0-SOL ER Execution)

**Source:** `reference/gasless-starter/anchor/programs/tip-jar/src/lib.rs`, `reference/gasless-starter/anchor/scripts/create-jar.ts`, and `reference/gasless-starter/anchor/app/src/lib/{config,payments,sponsored,chain}.ts`.

1. **One-time developer setup on L1 (`scripts/create-jar.ts:61-83`)**:
   - Create program state PDA + its SPL ATA (`create_jar`), then call `initEphemeralAtaIx` + `delegateEphemeralAtaIx` (from `@magicblock-labs/ephemeral-rollups-sdk`) and `delegate_jar`, all pinned to the same ER `VALIDATOR` (`MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57`).
   - `delegate_jar` (`programs/tip-jar/src/lib.rs:40-52`) enforces the validator stored in `Jar` so accounts cannot be delegated to a mismatched ER.
2. **Gasless SPL deposit/withdraw via Payments API (`app/src/lib/payments.ts:51-164`, `sponsored.ts:53-168`)**:
   - `POST https://payments.magicblock.app/v1/spl/{deposit,withdraw}` with `gasless: true` (devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`; min `0.50 USDC`, relay fee `0.20 USDC` debited on Solana).
   - **Mandatory local verification (`validatePayment`, `payments.ts:94-164`)**: rebuild the expected transaction locally using `delegateSpl` / `withdrawSpl` + the `0.20 USDC` relay transfer and assert `tx.serializeMessage().equals(expected.serializeMessage())` before co-signing.
   - Persist a receipt in `localStorage` before sending and reconcile on reload (`sponsored.ts:87-168`) to prevent double-charging on timeouts.
3. **0-SOL ER transactions (`app/src/lib/chain.ts:76-129`)**:
   - Because ER transactions have zero base fee, a 0-SOL embedded keypair (`wallet.ts`) can act as `feePayer` directly on the ER.
   - Pre-fetches the next ER blockhash in the background (one blockhash per tx) and polls `getSignatureStatuses` every `50ms` instead of opening a per-tx `confirmTransaction` WebSocket — directly applicable to Snatchers' 10 Hz `move(x, y)` client loop!
   - Program instructions (`tip`, `withdraw_tips`, `lib.rs:55-95`) use plain `anchor_spl::token::transfer` on the ER without calling the eSPL program directly.

---

### 4.7 Private Ephemeral Rollups (PER): Rock Paper Scissor & Sealed Auction

Both templates use the **modern ER-local `EphemeralPermission` v2 API** (`ephemeral-rollups-sdk` with `features = ["anchor", "access-control"]`), **not** legacy base-layer permission delegation.

#### Rock Paper Scissor (`reference/rock-paper-scissor/anchor/`)

- **Pre-fund rent on L1** (`programs/anchor-rock-paper-scissor/src/lib.rs:39-59,110-119`):
  - Before delegation, transfer `ephemeral_rollups_sdk::ephemeral_accounts::rent(EphemeralPermission::size_of(member_count) as u32)` into each data PDA (`Game` with 2 members, each `PlayerChoice` with 1 member) so the PDA pays its own ER permission rent.
- **Delegate data PDAs to TEE validator** (`lib.rs:522-536`):
  - Delegate only the data PDAs to `MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo` (`https://devnet-tee.magicblock.app`).
- **Create permission on ER (`init_permission`, `lib.rs:544-582`)**:
  ```rust
  CreateEphemeralPermissionCpi {
      payer: permissioned_account,
      permissioned_account,
      permission, // PDA [b"permission", permissioned_account] under PERMISSION_PROGRAM_ID
      vault: ephemeral_vault, // EPHEMERAL_VAULT_ID
      magic_program,
      permission_program, // PERMISSION_PROGRAM_ID
      args: EphemeralMembersArgs { is_private, members },
  }
  .invoke_signed(&[pda_signer_seeds])?;
  ```
  Members use `Member { flags: AUTHORITY_FLAG | TX_LOGS_FLAG, pubkey }`.
- **Update permission on ER (`reveal_round`, `lib.rs:231-285`; `next_round`, `lib.rs:347-403`)**:
  - Flip private → public via `UpdateEphemeralPermissionCpi` with `EphemeralMembersArgs { is_private: false, members: vec![] }` (shrinks account and refunds rent delta back to the PDA).
  - Flip public → private on next round with the same PDA without leaving the ER (reuses the refunded rent).
- **Client TEE authentication (`app/src/lib/rps.ts:148-177,276-332`)**:
  - Obtain a per-identity token via `getAuthToken(TEE_ENDPOINT, pubkey, signMessage)` and pass `?token=<jwt>` on both HTTP RPC and WebSocket URLs (`https://devnet-tee.magicblock.app?token=...`).
  - Derive permission PDA with `permissionPdaFromAccount(account)` and wait after creation with `waitUntilPermissionActive(TEE_ENDPOINT, pda)`.
  - Directly maps to Snatchers PER Spike S-SP5 (Option A: `Base` PDAs private to owner, dynamically calling `UpdateEphemeralPermissionCpi` to add/remove an intruder when entering/leaving a base).

#### Sealed Auction (`reference/sealed-auction/anchor/`)

Demonstrates combining **PER** + **ER-only `#[ephemeral_accounts]`** + **Ephemeral SPL Token**:

- **ER-only ephemeral accounts (`#[ephemeral_accounts]`, `programs/sealed-auction/src/lib.rs:196,502,570,810-848,960-1059`)**:
  - Annotate the context with `#[ephemeral_accounts]`, mark the rent sponsor PDA with `sponsor` (`auction`), and mark the ER-only account with `eph` (`bid`).
  - Creates the ER-only account via generated `ctx.accounts.create_ephemeral_bid((8 + Bid::LEN) as u32)?` (L196) and closes it via `ctx.accounts.close_ephemeral_bid()?` (L570) / `close_ephemeral_winning_bid()?` (L502).
  - Ephemeral accounts never commit to L1; `undelegate_auction` enforces `closed_bid_count == bid_count` (L351-355) so all rent returns to the sponsor PDA before undelegation.
- **PER permission create + close (`lib.rs:144-175,227-275,723-736`)**:
  - Creates public permission on `Auction` (`is_private: false`, L161-173) and private permission on each `Bid` (`is_private: true`, members `[auctioneer, bidder]`, flags `AUTHORITY_FLAG | TX_LOGS_FLAG | TX_MESSAGE_FLAG | TX_BALANCES_FLAG`, L255-271, L581-586).
  - Closes bid permissions on settlement/refund via `CloseEphemeralPermissionCpi` (L723-736) using both `sponsor_signers` and `bid_signers`.
- **Direct eSPL eATA CPI (`lib.rs:101-119,600-678`)**:
  - Initializes and delegates the auction PDA's Token B eATA on L1 via raw CPI discriminators `0` (`init_ephemeral_ata`) and `4` (`delegate_ephemeral_ata`) to `SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2`. (For new code on SDK `0.18+`/`0.20+`, prefer the `ephemeral-spl-api` / SDK `spl` builders shown in `tests-magicsvm-rs/tests/magicsvm.rs:16-22` over raw discriminator bytes.)
