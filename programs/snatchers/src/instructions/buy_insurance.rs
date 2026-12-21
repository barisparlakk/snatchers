use anchor_lang::prelude::*;

use crate::{
    constants::{ms_to_slots, INSURANCE_COST_MILLI, INSURANCE_DURATION_MS},
    errors::SnatchersError,
    instructions::place::OwnPedestal,
};

/// Insures one occupied pedestal. Buying again restarts the timer. `deposit` pays the owner when
/// a thief completes the steal while the cover is active.
pub fn handle<'info>(ctx: Context<'info, OwnPedestal<'info>>, pedestal_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    require!(
        ctx.remaining_accounts.is_empty(),
        SnatchersError::InvalidRoomAccounts
    );
    let (now, index) = accounts.validate(pedestal_idx)?;
    require!(
        accounts.base.pedestals[index].is_some(),
        SnatchersError::EmptyPedestal
    );
    accounts.player.cash = accounts
        .player
        .cash
        .checked_sub(INSURANCE_COST_MILLI)
        .ok_or(SnatchersError::InsufficientCash)?;
    accounts.base.insured_until_slot[index] = now.saturating_add(ms_to_slots(
        INSURANCE_DURATION_MS,
        u64::from(accounts.room.ms_per_slot),
    ));
    Ok(())
}
