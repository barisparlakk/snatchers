use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{ms_to_slots, PointPx, BASES, TAG_RANGE_PX, TAG_STUN_DURATION_MS},
    errors::SnatchersError,
    instructions::{
        crank_tick::{accrue_income, settle_seats},
        move_player::{active_slot, inside_base, squared_distance},
    },
    state::{Base, Carried, CarryKind, PlayerState, Room, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

const GRAB_RANGE_PX: u16 = TAG_RANGE_PX;

#[derive(Accounts, Session)]
pub struct Raid<'info> {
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
    #[account(mut)]
    pub rival_player: Box<Account<'info, PlayerState>>,
    #[account(mut)]
    pub rival_base: Box<Account<'info, Base>>,
}

impl Raid<'_> {
    fn validate(&self, rival_idx: u8) -> Result<u64> {
        if self.payer.key() != self.player.authority {
            let valid = self.is_valid().map_err(|_| SnatchersError::NotOwner)?;
            require!(valid, SnatchersError::NotOwner);
        }
        let now = active_slot(&self.room, &self.player)?;
        require!(rival_idx != self.player.base_idx, SnatchersError::NotOwner);
        validate_rival(&self.room, rival_idx, &self.rival_player, &self.rival_base)?;
        Ok(now)
    }
}

pub fn grab<'info>(ctx: Context<'info, Raid<'info>>, base_idx: u8, pedestal_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    let now = accounts.validate(base_idx)?;
    require!(
        accounts.player.carrying.is_none(),
        SnatchersError::AlreadyCarrying
    );

    let base = &BASES[usize::from(base_idx)];
    let index = usize::from(pedestal_idx);
    let pedestal = base
        .pedestals
        .get(index)
        .ok_or(SnatchersError::InvalidPedestal)?;
    let position = PointPx {
        x: accounts.player.x,
        y: accounts.player.y,
    };
    // Movement already checks the lock when entering. Players who were inside
    // when the lock was activated can still finish their raid.
    require!(
        inside_base(position, base)
            && squared_distance(position, pedestal.px) <= u64::from(GRAB_RANGE_PX).pow(2),
        SnatchersError::NotInRange
    );
    let creature = accounts.rival_base.pedestals[index].ok_or(SnatchersError::EmptyPedestal)?;
    require!(
        accounts.rival_base.reserved_pedestals & (1 << index) == 0,
        SnatchersError::NoFreePedestal
    );

    settle_pair(
        &mut accounts.room,
        (&mut accounts.player, &accounts.base),
        (&mut accounts.rival_player, &accounts.rival_base),
        now,
        ctx.remaining_accounts,
    )?;
    accounts.rival_base.pedestals[index] = None;
    accounts.rival_base.reserved_pedestals |= 1 << index;
    accounts.player.carrying = Some(Carried {
        creature,
        from_base: base_idx,
        from_pedestal: pedestal_idx,
        kind: CarryKind::Stolen,
    });
    accounts.player.deposit_crossing_creature_id = None;
    Ok(())
}

pub fn tag<'info>(ctx: Context<'info, Raid<'info>>, carrier_base_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    let now = accounts.validate(carrier_base_idx)?;
    let carry = accounts
        .rival_player
        .carrying
        .ok_or(SnatchersError::NotCarrying)?;
    require!(
        carry.kind == CarryKind::Stolen && carry.from_base == accounts.player.base_idx,
        SnatchersError::NotOwner
    );
    let tagger = PointPx {
        x: accounts.player.x,
        y: accounts.player.y,
    };
    let carrier = PointPx {
        x: accounts.rival_player.x,
        y: accounts.rival_player.y,
    };
    require!(
        squared_distance(tagger, carrier) <= u64::from(TAG_RANGE_PX).pow(2),
        SnatchersError::NotInRange
    );

    settle_pair(
        &mut accounts.room,
        (&mut accounts.player, &accounts.base),
        (&mut accounts.rival_player, &accounts.rival_base),
        now,
        ctx.remaining_accounts,
    )?;
    restore_stolen(&mut accounts.base, carry)?;
    accounts.rival_player.carrying = None;
    accounts.rival_player.deposit_crossing_creature_id = None;
    accounts.rival_player.stunned_until_slot = now.saturating_add(ms_to_slots(
        TAG_STUN_DURATION_MS,
        u64::from(accounts.room.ms_per_slot),
    ));
    Ok(())
}

pub(super) fn validate_rival(
    room: &Account<Room>,
    index: u8,
    player: &Account<PlayerState>,
    base: &Account<Base>,
) -> Result<()> {
    let owner = room
        .players
        .get(usize::from(index))
        .ok_or(SnatchersError::InvalidBase)?;
    require!(*owner != Pubkey::default(), SnatchersError::EmptySeat);
    let room_key = room.key();
    let player_key = Pubkey::find_program_address(
        &[PLAYER_SEED, room_key.as_ref(), owner.as_ref()],
        &crate::ID,
    )
    .0;
    let base_key =
        Pubkey::find_program_address(&[BASE_SEED, room_key.as_ref(), &[index]], &crate::ID).0;
    require!(
        player.key() == player_key
            && player.room == room_key
            && player.base_idx == index
            && player.authority == *owner
            && base.key() == base_key
            && base.room == room_key
            && base.owner == *owner,
        SnatchersError::InvalidRoomAccounts
    );
    Ok(())
}

pub(super) fn settle_pair<'info>(
    room: &mut Account<'info, Room>,
    first: (&mut PlayerState, &Base),
    second: (&mut PlayerState, &Base),
    now: u64,
    remaining: &'info [AccountInfo<'info>],
) -> Result<()> {
    let explicit = (1 << first.0.base_idx) | (1 << second.0.base_idx);
    accrue_income(room, first.0, first.1, now);
    accrue_income(room, second.0, second.1, now);
    settle_seats(room, now, explicit, remaining)
}

pub(super) fn reserved_slot(base: &Base, carry: Carried) -> Result<usize> {
    let index = usize::from(carry.from_pedestal);
    let pedestal = base
        .pedestals
        .get(index)
        .ok_or(SnatchersError::InvalidPedestal)?;
    require!(
        pedestal.is_none() && base.reserved_pedestals & (1 << index) != 0,
        SnatchersError::InvalidRoomAccounts
    );
    Ok(index)
}

pub(super) fn restore_stolen(base: &mut Base, carry: Carried) -> Result<()> {
    let index = reserved_slot(base, carry)?;
    base.pedestals[index] = Some(carry.creature);
    base.reserved_pedestals &= !(1 << index);
    Ok(())
}
