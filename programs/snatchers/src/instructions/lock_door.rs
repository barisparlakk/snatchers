use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{ms_to_slots, DOOR_LOCK_DURATION_MS, DOOR_LOCK_RECHARGE_MS},
    errors::SnatchersError,
    instructions::move_player::running_slot,
    state::{Base, PlayerState, Room, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

#[derive(Accounts, Session)]
pub struct LockDoor<'info> {
    pub payer: Signer<'info>,
    #[account(seeds = [ROOM_SEED, &room.id.to_le_bytes()], bump)]
    pub room: Box<Account<'info, Room>>,
    #[account(
        seeds = [PLAYER_SEED, room.key().as_ref(), player.authority.as_ref()],
        bump,
        has_one = room @ SnatchersError::InvalidRoomAccounts
    )]
    pub player: Box<Account<'info, PlayerState>>,
    #[session(signer = payer, authority = player.authority.key())]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
    #[account(
        mut,
        seeds = [BASE_SEED, room.key().as_ref(), &[player.base_idx]],
        bump,
        has_one = room @ SnatchersError::InvalidRoomAccounts,
        constraint = base.owner == player.authority @ SnatchersError::NotOwner
    )]
    pub base: Box<Account<'info, Base>>,
}

/// Locks the caller's own door from anywhere in the arena. `move_player` enforces the lock on
/// entry only, so rivals already inside can finish and leave.
pub fn handle(ctx: Context<LockDoor>) -> Result<()> {
    let accounts = ctx.accounts;
    if accounts.payer.key() != accounts.player.authority {
        let valid = accounts.is_valid().map_err(|_| SnatchersError::NotOwner)?;
        require!(valid, SnatchersError::NotOwner);
    }
    let now = running_slot(&accounts.room)?;
    let base = &mut accounts.base;
    require!(now >= base.lock_ready_slot, SnatchersError::LockRecharging);

    let ms_per_slot = u64::from(accounts.room.ms_per_slot);
    base.lock_until_slot = now.saturating_add(ms_to_slots(DOOR_LOCK_DURATION_MS, ms_per_slot));
    // The recharge starts when the lock ends.
    base.lock_ready_slot = base
        .lock_until_slot
        .saturating_add(ms_to_slots(DOOR_LOCK_RECHARGE_MS, ms_per_slot));
    Ok(())
}
