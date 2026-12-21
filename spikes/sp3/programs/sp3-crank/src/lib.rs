//! Ephemeral Rollup Hydra crank benchmark program for Spike S-SP3.
//!
//! Measures:
//! 1. 1 Hz scheduled tick reliability (missed ticks, slot lag, jitter, drift) over 5+ minutes.
//! 2. Explicit Hydra crank cancellation and ephemeral rent refund back to the sponsor PDA.
//! 3. Max compute units (CU) and account fan-out per single crank tick via realistic
//!    Snatchers pedestal-income settlement (`tick_work`) across delegated `SimBase` PDAs.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::SysvarId;
use anchor_lang::system_program::{transfer, Transfer};
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::consts::{MAGIC_ACCOUNT_VAULT_ID, MAGIC_PROGRAM_ID};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::crank::hydra::{
    ephemeral as hydra_cpi, find_ephemeral_crank_pda, require_hydra_crank, CreateArgs,
};
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use ephemeral_rollups_sdk::ephemeral_accounts::rent as ephemeral_rent;
use hydra_api::consts::MAX_ACCOUNTS;
use hydra_api::instruction::{SchedMeta, ScheduledIx};
use hydra_api::state::{crank_account_size, region_len_for};

declare_id!("7H3LrhKEGmskEqXvDZy7CSMw4LHr6RjkX8KcSXmyWDZK");

pub const COUNTER_SEED: &[u8] = b"counter";
pub const SIM_BASE_SEED: &[u8] = b"sim_base";
pub const PEDESTALS_PER_BASE: usize = 6;

/// Size in bytes of `tick_work(u32)` instruction data: 8-byte Anchor discriminator + 4-byte `u32`.
pub const MAX_SCHEDULED_IX_DATA_LEN: usize = 8 + 4;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ScheduleTickArgs {
    /// 32-byte seed for the Hydra ephemeral crank PDA: `[b"crank", counter, seed]`.
    pub seed: [u8; 32],
    /// Ephemeral Rollup slots between executions (e.g. 20 locally @ 50 ms/slot, 100 on devnet @ 10 ms/slot).
    pub interval_slots: u64,
    /// Number of executions (`0` = infinite until cancelled).
    pub iterations: u64,
    /// Compute-unit limit emitted by the cranker via `SetComputeUnitLimit` (`0` = default 200k/ix, max 1,400,000).
    pub cu_limit: u32,
    /// Number of pedestal-income updates to execute when `use_work_ix` is true.
    pub work_iters: u32,
    /// When `false`, schedules minimal `tick()`; when `true`, schedules `tick_work(work_iters)`
    /// with `remaining_accounts` forwarded as writable `SimBase` metas.
    pub use_work_ix: bool,
}

#[ephemeral]
#[program]
pub mod sp3_crank {
    use super::*;

    /// Initialize a `Counter` PDA on L1 and pre-fund it with ephemeral rent for Hydra crank sponsorship.
    ///
    /// `max_crank_accounts` sets the upper bound on account metas in the scheduled instruction
    /// (at least 2: `counter` + `instructions_sysvar`, plus any `SimBase` accounts).
    /// `fund_cranks` multiplies the crank rent deposit (useful if scheduling multiple cranks without
    /// cancelling between them; `0` is treated as `1`).
    pub fn initialize(
        ctx: Context<Initialize>,
        nonce: u64,
        max_crank_accounts: u8,
        fund_cranks: u8,
    ) -> Result<()> {
        let meta_count = usize::from(max_crank_accounts.max(2));
        require!(meta_count <= MAX_ACCOUNTS, Sp3Error::TooManyAccounts);
        let crank_slots = u64::from(fund_cranks.max(1));

        let counter_info = ctx.accounts.counter.to_account_info();
        let per_crank_rent = crank_rent_for(meta_count, MAX_SCHEDULED_IX_DATA_LEN);
        let needed = Rent::get()?
            .minimum_balance(counter_info.data_len())
            .checked_add(
                per_crank_rent
                    .checked_mul(crank_slots)
                    .ok_or(Sp3Error::MathOverflow)?,
            )
            .ok_or(Sp3Error::MathOverflow)?;
        let missing = needed.saturating_sub(counter_info.lamports());
        if missing > 0 {
            transfer(
                CpiContext::new(
                    ctx.accounts.system_program.key(),
                    Transfer {
                        from: ctx.accounts.user.to_account_info(),
                        to: counter_info,
                    },
                ),
                missing,
            )?;
        }

        let counter = &mut ctx.accounts.counter;
        counter.authority = ctx.accounts.user.key();
        counter.nonce = nonce;
        counter.crank = Pubkey::default();
        counter.count = 0;
        counter.start_slot = 0;
        counter.interval_slots = 0;
        counter.first_slot = 0;
        counter.last_slot = 0;
        counter.last_unix_ts = 0;
        counter.work_iters = 0;
        counter.total_income_accrued = 0;
        counter.bump = ctx.bumps.counter;
        Ok(())
    }

    /// Initialize one `SimBase` PDA on L1 representing a Snatchers player's 6-pedestal base.
    pub fn init_sim_base(ctx: Context<InitSimBase>, base_idx: u8) -> Result<()> {
        let clock = Clock::get()?;
        let base = &mut ctx.accounts.sim_base;
        base.counter = ctx.accounts.counter.key();
        base.base_idx = base_idx;
        base.cash = 0;
        base.last_settle_slot = clock.slot;
        base.lock_until_slot = clock.slot.saturating_add(500);
        base.income_milli = [1_200, 2_500, 4_000, 8_500, 15_000, 32_000];
        base.insured_until_slot = [
            clock.slot.saturating_add(200),
            clock.slot.saturating_add(400),
            clock.slot.saturating_add(600),
            clock.slot.saturating_add(800),
            clock.slot.saturating_add(1_000),
            clock.slot.saturating_add(1_200),
        ];
        base.bump = ctx.bumps.sim_base;
        Ok(())
    }

    /// Delegate a `Counter` PDA from L1 to the target ER validator (`remaining_accounts[0]`).
    pub fn delegate_counter(ctx: Context<DelegateCounter>, nonce: u64) -> Result<()> {
        let counter_data = {
            let data = ctx.accounts.pda.try_borrow_data()?;
            Counter::try_deserialize(&mut &data[..])?
        };
        require_keys_eq!(
            counter_data.authority,
            ctx.accounts.payer.key(),
            Sp3Error::Unauthorized
        );
        require_eq!(counter_data.nonce, nonce, Sp3Error::InvalidNonce);

        let nonce_bytes = nonce.to_le_bytes();
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[
                COUNTER_SEED,
                counter_data.authority.as_ref(),
                nonce_bytes.as_ref(),
            ],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Delegate a `SimBase` PDA from L1 to the target ER validator (`remaining_accounts[0]`).
    pub fn delegate_sim_base(ctx: Context<DelegateSimBase>, base_idx: u8) -> Result<()> {
        let counter_data = {
            let data = ctx.accounts.counter.try_borrow_data()?;
            Counter::try_deserialize(&mut &data[..])?
        };
        require_keys_eq!(
            counter_data.authority,
            ctx.accounts.payer.key(),
            Sp3Error::Unauthorized
        );

        let base_data = {
            let data = ctx.accounts.pda.try_borrow_data()?;
            SimBase::try_deserialize(&mut &data[..])?
        };
        require_keys_eq!(
            base_data.counter,
            ctx.accounts.counter.key(),
            Sp3Error::BaseCounterMismatch
        );
        require_eq!(base_data.base_idx, base_idx, Sp3Error::InvalidBaseIndex);

        let counter_key = ctx.accounts.counter.key();
        let idx_seed = [base_idx];
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[SIM_BASE_SEED, counter_key.as_ref(), &idx_seed],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Create a Hydra ephemeral crank on the ER sponsored and owned by the delegated `Counter` PDA.
    ///
    /// Setting `authority = counter.key()` lets the program cancel the crank via PDA signing and
    /// ensures Hydra refunds the crank's ephemeral rent from `EPHEMERAL_VAULT_ID` directly back
    /// into `counter`.
    pub fn schedule_tick(ctx: Context<ScheduleTick>, args: ScheduleTickArgs) -> Result<()> {
        require!(args.interval_slots > 0, Sp3Error::InvalidInterval);

        let counter_key = ctx.accounts.counter.key();
        let (expected_crank, _) = find_ephemeral_crank_pda(&counter_key.to_bytes(), &args.seed);
        require_keys_eq!(
            ctx.accounts.crank.key(),
            Pubkey::new_from_array(expected_crank.to_bytes()),
            ErrorCode::ConstraintSeeds
        );

        let mut metas = Vec::with_capacity(2 + ctx.remaining_accounts.len());
        metas.push(SchedMeta::writable(counter_key.to_bytes()));
        metas.push(SchedMeta::readonly(Instructions::id().to_bytes()));

        let ix_data = if args.use_work_ix {
            for acc in ctx.remaining_accounts.iter() {
                metas.push(SchedMeta::writable(acc.key().to_bytes()));
            }
            require!(metas.len() <= MAX_ACCOUNTS, Sp3Error::TooManyAccounts);
            anchor_lang::InstructionData::data(&crate::instruction::TickWork {
                work_iters: args.work_iters,
            })
        } else {
            anchor_lang::InstructionData::data(&crate::instruction::Tick {})
        };

        let start_slot = Clock::get()?
            .slot
            .checked_add(args.interval_slots)
            .ok_or(Sp3Error::MathOverflow)?;

        let authority = ctx.accounts.counter.authority;
        let nonce_bytes = ctx.accounts.counter.nonce.to_le_bytes();
        let bump_seed = [ctx.accounts.counter.bump];
        let signer_seeds: &[&[u8]] = &[
            COUNTER_SEED,
            authority.as_ref(),
            nonce_bytes.as_ref(),
            &bump_seed,
        ];

        hydra_cpi::create(
            &ctx.accounts.counter.to_account_info(),
            &ctx.accounts.crank.to_account_info(),
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            &CreateArgs {
                seed: args.seed,
                authority: counter_key.to_bytes(),
                start_slot,
                interval_slots: args.interval_slots,
                remaining: args.iterations,
                priority_tip: 0,
                cu_limit: args.cu_limit,
                scheduled: &[ScheduledIx {
                    program_id: crate::ID.to_bytes(),
                    metas: &metas,
                    data: &ix_data,
                }],
            },
            &[signer_seeds],
        )?;

        let counter = &mut ctx.accounts.counter;
        counter.crank = ctx.accounts.crank.key();
        counter.start_slot = start_slot;
        counter.interval_slots = args.interval_slots;
        counter.count = 0;
        counter.first_slot = 0;
        counter.last_slot = 0;
        counter.last_unix_ts = 0;
        counter.work_iters = if args.use_work_ix { args.work_iters } else { 0 };
        Ok(())
    }

    /// Minimal 1 Hz scheduled tick. Callable only by the registered Hydra crank.
    pub fn tick(ctx: Context<Tick>) -> Result<()> {
        require_hydra_crank(
            &ctx.accounts.instructions_sysvar.to_account_info(),
            &ctx.accounts.counter.crank,
            0,
        )?;

        let clock = Clock::get()?;
        let counter = &mut ctx.accounts.counter;
        counter.count = counter.count.saturating_add(1);
        if counter.first_slot == 0 {
            counter.first_slot = clock.slot;
        }
        counter.last_slot = clock.slot;
        counter.last_unix_ts = clock.unix_timestamp;
        Ok(())
    }

    /// Compute-benchmark scheduled tick: settles `work_iters` pedestal-income updates across the
    /// delegated `SimBase` PDAs passed in `remaining_accounts`. Callable only by the Hydra crank.
    pub fn tick_work(ctx: Context<Tick>, work_iters: u32) -> Result<()> {
        require_hydra_crank(
            &ctx.accounts.instructions_sysvar.to_account_info(),
            &ctx.accounts.counter.crank,
            0,
        )?;

        let clock = Clock::get()?;
        let counter_key = ctx.accounts.counter.key();
        let interval = ctx.accounts.counter.interval_slots.max(1);

        let num_bases = ctx.remaining_accounts.len();
        let mut bases: Vec<SimBase> = Vec::with_capacity(num_bases);
        let mut elapsed_per_base: Vec<u64> = Vec::with_capacity(num_bases);

        for acc in ctx.remaining_accounts.iter() {
            require_keys_eq!(*acc.owner, crate::ID, Sp3Error::InvalidBaseOwner);
            let data = acc.try_borrow_data()?;
            let base = SimBase::try_deserialize(&mut &data[..])?;
            require_keys_eq!(base.counter, counter_key, Sp3Error::BaseCounterMismatch);
            let elapsed = clock.slot.saturating_sub(base.last_settle_slot).max(1);
            elapsed_per_base.push(elapsed);
            bases.push(base);
        }

        let mut total_accrued: u64 = 0;
        if num_bases > 0 {
            for iter in 0..work_iters {
                let idx = (iter as usize) % num_bases;
                let ped = ((iter as usize) / num_bases) % PEDESTALS_PER_BASE;
                let base = &mut bases[idx];
                let elapsed = core::hint::black_box(elapsed_per_base[idx]);
                let income = core::hint::black_box(u64::from(base.income_milli[ped]));

                // Realistic Snatchers tick checks: lock/insurance expiry + checked income accrual.
                if base.lock_until_slot > 0 && base.lock_until_slot <= clock.slot {
                    base.lock_until_slot = 0;
                }
                if base.insured_until_slot[ped] > 0 && base.insured_until_slot[ped] <= clock.slot {
                    base.insured_until_slot[ped] = 0;
                }
                let accrued = income
                    .saturating_mul(elapsed)
                    .checked_div(interval)
                    .unwrap_or(0);
                base.cash = base.cash.saturating_add(accrued);
                total_accrued = total_accrued.saturating_add(accrued);
            }

            for (acc, base) in ctx.remaining_accounts.iter().zip(bases.iter_mut()) {
                base.last_settle_slot = clock.slot;
                let mut data = acc.try_borrow_mut_data()?;
                let mut cursor: &mut [u8] = &mut data;
                base.try_serialize(&mut cursor)?;
            }
        }

        let counter = &mut ctx.accounts.counter;
        counter.count = counter.count.saturating_add(1);
        if counter.first_slot == 0 {
            counter.first_slot = clock.slot;
        }
        counter.last_slot = clock.slot;
        counter.last_unix_ts = clock.unix_timestamp;
        counter.work_iters = work_iters;
        counter.total_income_accrued = counter.total_income_accrued.saturating_add(total_accrued);
        Ok(())
    }

    /// Cancel the active Hydra crank on the ER and refund its ephemeral rent back to `counter`.
    pub fn cancel_crank(ctx: Context<CancelCrank>) -> Result<()> {
        require!(
            ctx.accounts.counter.crank != Pubkey::default(),
            Sp3Error::NoActiveCrank
        );
        require_keys_eq!(
            ctx.accounts.crank.key(),
            ctx.accounts.counter.crank,
            Sp3Error::CrankMismatch
        );

        let authority = ctx.accounts.counter.authority;
        let nonce_bytes = ctx.accounts.counter.nonce.to_le_bytes();
        let bump_seed = [ctx.accounts.counter.bump];
        let signer_seeds: &[&[u8]] = &[
            COUNTER_SEED,
            authority.as_ref(),
            nonce_bytes.as_ref(),
            &bump_seed,
        ];

        let counter_info = ctx.accounts.counter.to_account_info();
        hydra_cpi::cancel(
            &counter_info,
            &ctx.accounts.crank.to_account_info(),
            &counter_info,
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.magic_program.to_account_info(),
            &[signer_seeds],
        )?;

        ctx.accounts.counter.crank = Pubkey::default();
        Ok(())
    }

    /// Commit and undelegate `counter` (and any `SimBase` accounts passed in `remaining_accounts`).
    pub fn undelegate<'info>(ctx: Context<'info, Undelegate<'info>>) -> Result<()> {
        let mut accounts = Vec::with_capacity(1 + ctx.remaining_accounts.len());
        accounts.push(ctx.accounts.counter.to_account_info());
        for acc in ctx.remaining_accounts.iter() {
            accounts.push(acc.clone());
        }
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&accounts)
        .build_and_invoke()?;
        Ok(())
    }
}

/// Ephemeral rent of a Hydra crank holding one scheduled instruction with `num_accounts` metas
/// and `data_len` bytes of instruction data.
pub fn crank_rent_for(num_accounts: usize, data_len: usize) -> u64 {
    ephemeral_rent(crank_account_size(region_len_for(num_accounts, data_len)) as u32)
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + Counter::INIT_SPACE,
        seeds = [COUNTER_SEED, user.key().as_ref(), &nonce.to_le_bytes()],
        bump
    )]
    pub counter: Account<'info, Counter>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(base_idx: u8)]
pub struct InitSimBase<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        constraint = counter.authority == user.key() @ Sp3Error::Unauthorized
    )]
    pub counter: Account<'info, Counter>,
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + SimBase::INIT_SPACE,
        seeds = [SIM_BASE_SEED, counter.key().as_ref(), &[base_idx]],
        bump
    )]
    pub sim_base: Account<'info, SimBase>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateCounter<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: deserialized manually in the handler and verified via PDA seeds in `delegate_pda`.
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateSimBase<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: `Counter` PDA (may already be delegated on L1); deserialized manually for authority check.
    pub counter: UncheckedAccount<'info>,
    /// CHECK: `SimBase` PDA; deserialized manually and verified via PDA seeds in `delegate_pda`.
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ScheduleTick<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [COUNTER_SEED, counter.authority.as_ref(), &counter.nonce.to_le_bytes()],
        bump = counter.bump,
        constraint = counter.authority == payer.key() @ Sp3Error::Unauthorized
    )]
    pub counter: Account<'info, Counter>,
    /// CHECK: Hydra ephemeral crank PDA `[b"crank", counter, seed]`, checked in the handler.
    #[account(mut)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Ephemeral rent vault.
    #[account(mut, address = MAGIC_ACCOUNT_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Magic program.
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Hydra ephemeral program (`eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf`).
    #[account(address = hydra_api::ephemeral::ID)]
    pub hydra_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Tick<'info> {
    #[account(
        mut,
        seeds = [COUNTER_SEED, counter.authority.as_ref(), &counter.nonce.to_le_bytes()],
        bump = counter.bump
    )]
    pub counter: Account<'info, Counter>,
    /// CHECK: Instructions sysvar, inspected by `require_hydra_crank`.
    #[account(address = Instructions::id())]
    pub instructions_sysvar: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CancelCrank<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [COUNTER_SEED, counter.authority.as_ref(), &counter.nonce.to_le_bytes()],
        bump = counter.bump,
        constraint = counter.authority == payer.key() @ Sp3Error::Unauthorized
    )]
    pub counter: Account<'info, Counter>,
    /// CHECK: Active Hydra ephemeral crank PDA, verified against `counter.crank`.
    #[account(mut)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Ephemeral rent vault.
    #[account(mut, address = MAGIC_ACCOUNT_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Magic program.
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: Hydra ephemeral program (`eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf`).
    #[account(address = hydra_api::ephemeral::ID)]
    pub hydra_program: UncheckedAccount<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct Undelegate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [COUNTER_SEED, counter.authority.as_ref(), &counter.nonce.to_le_bytes()],
        bump = counter.bump,
        constraint = counter.authority == payer.key() @ Sp3Error::Unauthorized
    )]
    pub counter: Account<'info, Counter>,
}

#[account]
#[derive(InitSpace)]
pub struct Counter {
    pub authority: Pubkey,
    pub nonce: u64,
    pub crank: Pubkey,
    pub count: u64,
    pub start_slot: u64,
    pub interval_slots: u64,
    pub first_slot: u64,
    pub last_slot: u64,
    pub last_unix_ts: i64,
    pub work_iters: u32,
    pub total_income_accrued: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct SimBase {
    pub counter: Pubkey,
    pub base_idx: u8,
    pub cash: u64,
    pub last_settle_slot: u64,
    pub lock_until_slot: u64,
    pub income_milli: [u32; PEDESTALS_PER_BASE],
    pub insured_until_slot: [u64; PEDESTALS_PER_BASE],
    pub bump: u8,
}

#[error_code]
pub enum Sp3Error {
    #[msg("Signer does not match Counter authority")]
    Unauthorized,
    #[msg("Nonce does not match Counter account")]
    InvalidNonce,
    #[msg("Interval slots must be greater than zero")]
    InvalidInterval,
    #[msg("Too many accounts for a single Hydra scheduled instruction")]
    TooManyAccounts,
    #[msg("No active crank registered on Counter")]
    NoActiveCrank,
    #[msg("Crank account does not match Counter.crank")]
    CrankMismatch,
    #[msg("SimBase account is not owned by sp3_crank")]
    InvalidBaseOwner,
    #[msg("SimBase account does not belong to this Counter")]
    BaseCounterMismatch,
    #[msg("Base index does not match SimBase account")]
    InvalidBaseIndex,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_sizes_match_fields() {
        assert_eq!(
            Counter::INIT_SPACE,
            32 + 8 + 32 + 8 + 8 + 8 + 8 + 8 + 8 + 4 + 8 + 1
        );
        assert_eq!(SimBase::INIT_SPACE, 32 + 1 + 8 + 8 + 8 + 24 + 48 + 1);
    }

    #[test]
    fn crank_rent_increases_with_account_count() {
        let small = crank_rent_for(2, 8);
        let room = crank_rent_for(14, MAX_SCHEDULED_IX_DATA_LEN);
        assert!(small > 0);
        assert!(room > small);
    }
}
