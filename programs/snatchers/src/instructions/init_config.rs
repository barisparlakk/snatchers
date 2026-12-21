use anchor_lang::{prelude::*, solana_program::bpf_loader_upgradeable};

use crate::{
    errors::SnatchersError,
    state::{Config, CONFIG_SEED},
};

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(admin.key())
            @ SnatchersError::NotOwner
    )]
    pub program_data: Account<'info, ProgramData>,
    #[account(
        init,
        payer = admin,
        space = Config::DISCRIMINATOR.len() + Config::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

pub fn handle(ctx: Context<InitConfig>, treasury: Pubkey, core_collection: Pubkey) -> Result<()> {
    ctx.accounts.config.set_inner(Config {
        admin: ctx.accounts.admin.key(),
        treasury,
        core_collection,
        next_room_id: 0,
        next_creature_id: 0,
    });
    Ok(())
}
