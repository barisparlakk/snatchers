use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{PointPx, BASES, PEDESTALS_PER_BASE},
    errors::SnatchersError,
    instructions::{
        crank_tick::{accrue_income, settle_seats},
        move_player::{inside_base, running_slot},
    },
    state::{Base, CarryKind, PlayerState, Room, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

#[derive(Accounts, Session)]
pub struct OwnPedestal<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [ROOM_SEED, &room.id.to_le_bytes()], bump)]
    pub room: Box<Account<'info, Room>>,
    #[account(
        mut,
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

impl<'info> OwnPedestal<'info> {
    pub(super) fn validate(&self, pedestal_idx: u8) -> Result<(u64, usize)> {
        if self.payer.key() != self.player.authority {
            let valid = self.is_valid().map_err(|_| SnatchersError::NotOwner)?;
            require!(valid, SnatchersError::NotOwner);
        }
        let now = running_slot(&self.room)?;
        let base = BASES
            .get(usize::from(self.player.base_idx))
            .ok_or(SnatchersError::InvalidBase)?;
        let position = PointPx {
            x: self.player.x,
            y: self.player.y,
        };
        require!(inside_base(position, base), SnatchersError::NotInRange);
        let index = usize::from(pedestal_idx);
        require!(index < PEDESTALS_PER_BASE, SnatchersError::InvalidPedestal);
        Ok((now, index))
    }

    pub(super) fn settle(
        &mut self,
        now: u64,
        remaining: &'info [AccountInfo<'info>],
    ) -> Result<()> {
        accrue_income(&mut self.room, &mut self.player, &self.base, now);
        settle_seats(&mut self.room, now, 1 << self.player.base_idx, remaining)
    }
}

pub fn handle<'info>(ctx: Context<'info, OwnPedestal<'info>>, pedestal_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    let (now, index) = accounts.validate(pedestal_idx)?;
    let carry = accounts
        .player
        .carrying
        .ok_or(SnatchersError::NotCarrying)?;
    // A stolen creature goes through `deposit`, which transfers ownership.
    require!(
        carry.kind == CarryKind::Bought,
        SnatchersError::DepositCrossingRequired
    );
    require!(
        accounts.base.pedestals[index].is_none()
            && accounts.base.reserved_pedestals & (1 << index) == 0,
        SnatchersError::NoFreePedestal
    );

    accounts.settle(now, ctx.remaining_accounts)?;
    accounts.base.pedestals[index] = Some(carry.creature);
    accounts.player.carrying = None;
    accounts.player.deposit_crossing_creature_id = None;
    Ok(())
}
