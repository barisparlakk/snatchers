use anchor_lang::prelude::*;

use crate::{
    constants::calc_creature_bank_value_milli, errors::SnatchersError,
    instructions::place::OwnPedestal,
};

pub fn handle<'info>(ctx: Context<'info, OwnPedestal<'info>>, pedestal_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    let (now, index) = accounts.validate(pedestal_idx)?;
    let creature = accounts.base.pedestals[index].ok_or(SnatchersError::EmptyPedestal)?;
    let value =
        calc_creature_bank_value_milli(creature.species, creature.rarity, creature.mutation);

    accounts.settle(now, ctx.remaining_accounts)?;
    accounts.player.cash = accounts
        .player
        .cash
        .checked_add(value)
        .ok_or(SnatchersError::CounterOverflow)?;
    accounts.base.pedestals[index] = None;
    accounts.base.insured_until_slot[index] = 0;
    Ok(())
}
