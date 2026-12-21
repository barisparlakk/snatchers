//! Snatchers game program.

use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry");

#[program]
pub mod snatchers {
    use super::*;

    pub fn init_config(
        ctx: Context<InitConfig>,
        treasury: Pubkey,
        core_collection: Pubkey,
    ) -> Result<()> {
        instructions::init_config::handle(ctx, treasury, core_collection)
    }

    pub fn create_room(
        ctx: Context<CreateRoom>,
        max_players: u8,
        fill_with_bots: bool,
        ms_per_slot: u16,
    ) -> Result<()> {
        instructions::create_room::handle(ctx, max_players, fill_with_bots, ms_per_slot)
    }

    pub fn join_room(ctx: Context<JoinRoom>, base_idx: u8) -> Result<()> {
        instructions::join_room::handle(ctx, base_idx)
    }
}
