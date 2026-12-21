//! Snatchers game program.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::cpi::undelegate_account;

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

    pub fn end_round(ctx: Context<EndRound>) -> Result<()> {
        instructions::end_round::handle(ctx)
    }

    pub fn settle_round<'info>(
        ctx: Context<'info, ReleaseRoomAccounts<'info>>,
        player_mask: u8,
        base_mask: u8,
    ) -> Result<()> {
        instructions::end_round::settle(ctx, player_mask, base_mask)
    }

    pub fn abort_room<'info>(
        ctx: Context<'info, ReleaseRoomAccounts<'info>>,
        player_mask: u8,
        base_mask: u8,
    ) -> Result<()> {
        instructions::end_round::abort(ctx, player_mask, base_mask)
    }

    pub fn finalize_room(ctx: Context<FinalizeRoom>) -> Result<()> {
        instructions::end_round::finalize(ctx)
    }

    pub fn move_player(
        ctx: Context<MovePlayer>,
        x: u16,
        y: u16,
        client_sequence: u64,
    ) -> Result<()> {
        instructions::move_player::handle(ctx, x, y, client_sequence)
    }

    // Preserve the MagicBlock undelegation ABI while recording the room's L1 return.
    pub fn process_undelegation(
        ctx: Context<InitializeAfterUndelegation>,
        account_seeds: Vec<Vec<u8>>,
    ) -> Result<()> {
        let accounts = ctx.accounts;
        let is_room = account_seeds
            .first()
            .is_some_and(|seed| seed == state::ROOM_SEED);
        undelegate_account(
            &accounts.base_account,
            &id(),
            &accounts.buffer,
            &accounts.payer,
            &accounts.system_program,
            account_seeds,
        )?;
        if is_room {
            instructions::delegate::record_room_return(&accounts.base_account)?;
        }
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeAfterUndelegation<'info> {
    /// CHECK: The SDK restores the PDA from the authenticated buffer.
    #[account(mut)]
    pub base_account: UncheckedAccount<'info>,
    /// CHECK: The SDK verifies the canonical delegation-program owner and signer.
    #[account(
        seeds = [b"undelegate-buffer", base_account.key().as_ref()],
        bump,
        seeds::program = ephemeral_rollups_sdk::id()
    )]
    pub buffer: UncheckedAccount<'info>,
    /// CHECK: Passed through to the SDK for account restoration.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,
    /// CHECK: The SDK expects the system program.
    #[account(address = anchor_lang::system_program::ID)]
    pub system_program: UncheckedAccount<'info>,
}
