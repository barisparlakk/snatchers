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

    pub fn add_bot_authority(ctx: Context<AddBotAuthority>, authority: Pubkey) -> Result<()> {
        instructions::assign_bot::add_bot_authority(ctx, authority)
    }

    pub fn remove_bot_authority(ctx: Context<RemoveBotAuthority>) -> Result<()> {
        instructions::assign_bot::remove_bot_authority(ctx)
    }

    pub fn assign_bot(ctx: Context<AssignBot>, base_idx: u8) -> Result<()> {
        instructions::assign_bot::assign_bot(ctx, base_idx)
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

    pub fn start_round<'info>(ctx: Context<'info, StartRound<'info>>) -> Result<()> {
        instructions::start_round::handle(ctx)
    }

    pub fn crank_tick<'info>(ctx: Context<'info, CrankTick<'info>>) -> Result<()> {
        instructions::crank_tick::handle(ctx)
    }

    pub fn schedule_crank(ctx: Context<ScheduleCrank>) -> Result<()> {
        instructions::crank_tick::schedule(ctx)
    }

    pub fn vrf_callback(ctx: Context<VrfCallback>, randomness: [u8; 32]) -> Result<()> {
        instructions::vrf::callback(ctx, randomness)
    }

    pub fn end_round<'info>(ctx: Context<'info, EndRound<'info>>) -> Result<()> {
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

    pub fn buy(ctx: Context<Buy>, belt_slot: u8, expected_creature_id: u64) -> Result<()> {
        instructions::buy::handle(ctx, belt_slot, expected_creature_id)
    }

    pub fn place<'info>(ctx: Context<'info, OwnPedestal<'info>>, pedestal_idx: u8) -> Result<()> {
        instructions::place::handle(ctx, pedestal_idx)
    }

    pub fn sell_to_bank<'info>(
        ctx: Context<'info, OwnPedestal<'info>>,
        pedestal_idx: u8,
    ) -> Result<()> {
        instructions::sell_to_bank::handle(ctx, pedestal_idx)
    }

    pub fn buy_insurance<'info>(
        ctx: Context<'info, OwnPedestal<'info>>,
        pedestal_idx: u8,
    ) -> Result<()> {
        instructions::buy_insurance::handle(ctx, pedestal_idx)
    }

    pub fn lock_door(ctx: Context<LockDoor>) -> Result<()> {
        instructions::lock_door::handle(ctx)
    }

    pub fn grab<'info>(
        ctx: Context<'info, Raid<'info>>,
        base_idx: u8,
        pedestal_idx: u8,
    ) -> Result<()> {
        instructions::raid::grab(ctx, base_idx, pedestal_idx)
    }

    pub fn deposit<'info>(ctx: Context<'info, Deposit<'info>>) -> Result<()> {
        instructions::deposit::handle(ctx)
    }

    pub fn tag<'info>(ctx: Context<'info, Raid<'info>>, carrier_base_idx: u8) -> Result<()> {
        instructions::raid::tag(ctx, carrier_base_idx)
    }

    pub fn drop<'info>(ctx: Context<'info, DropCreature<'info>>) -> Result<()> {
        instructions::drop::handle(ctx)
    }

    pub fn set_collection(ctx: Context<SetCollection>, uri: String) -> Result<()> {
        instructions::cash_out::set_collection(ctx, uri)
    }

    pub fn cash_out(ctx: Context<CashOut>, pedestal_idx: u8) -> Result<()> {
        instructions::cash_out::cash_out(ctx, pedestal_idx)
    }
}
