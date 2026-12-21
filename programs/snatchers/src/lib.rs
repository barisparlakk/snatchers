//! Snatchers game program.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry");

#[ephemeral]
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

    pub fn delegate_room<'info>(ctx: Context<'info, DelegateRoom<'info>>) -> Result<()> {
        instructions::delegate::room(ctx)
    }

    pub fn delegate_player(ctx: Context<DelegatePlayer>, base_idx: u8) -> Result<()> {
        instructions::delegate::player(ctx, base_idx)
    }

    pub fn delegate_base(ctx: Context<DelegateBase>, base_idx: u8) -> Result<()> {
        instructions::delegate::base(ctx, base_idx)
    }

    pub fn start_round(ctx: Context<StartRound>) -> Result<()> {
        instructions::start_round::handle(ctx)
    }

    pub fn end_round<'info>(ctx: Context<'info, EndRound<'info>>) -> Result<()> {
        instructions::end_round::handle(ctx)
    }

    pub fn move_player(
        ctx: Context<MovePlayer>,
        x: u16,
        y: u16,
        client_sequence: u64,
    ) -> Result<()> {
        instructions::move_player::handle(ctx, x, y, client_sequence)
    }
}
