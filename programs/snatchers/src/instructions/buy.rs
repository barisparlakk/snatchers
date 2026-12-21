use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{calc_creature_price_milli, PointPx, TAG_RANGE_PX},
    errors::SnatchersError,
    instructions::{
        crank_tick::belt_position,
        move_player::{active_slot, squared_distance},
    },
    state::{Carried, CarryKind, PlayerState, Room, PLAYER_SEED, ROOM_SEED},
};

// The configuration currently defines only one interaction radius.
const BUY_RANGE_PX: u16 = TAG_RANGE_PX;

#[derive(Accounts, Session)]
pub struct Buy<'info> {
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
}

pub fn handle(ctx: Context<Buy>, belt_slot: u8, expected_creature_id: u64) -> Result<()> {
    let accounts = ctx.accounts;
    if accounts.payer.key() != accounts.player.authority {
        let valid = accounts.is_valid().map_err(|_| SnatchersError::NotOwner)?;
        require!(valid, SnatchersError::NotOwner);
    }

    let room = &mut accounts.room;
    let player = &mut accounts.player;
    let now = active_slot(room, player)?;
    require!(player.carrying.is_none(), SnatchersError::AlreadyCarrying);

    let index = usize::from(belt_slot);
    let item = room
        .conveyor
        .get(index)
        .copied()
        .flatten()
        // An expired or purchased creature can be replaced in the same slot.
        .filter(|item| item.creature.id == expected_creature_id)
        .ok_or(SnatchersError::EmptyBeltSlot)?;
    let position =
        belt_position(&item, now, room.ms_per_slot).ok_or(SnatchersError::EmptyBeltSlot)?;
    let player_position = PointPx {
        x: player.x,
        y: player.y,
    };
    require!(
        squared_distance(player_position, position) <= u64::from(BUY_RANGE_PX).pow(2),
        SnatchersError::NotInRange
    );

    let mut creature = item.creature;
    let price = calc_creature_price_milli(creature.species, creature.rarity);
    player.cash = player
        .cash
        .checked_sub(price)
        .ok_or(SnatchersError::InsufficientCash)?;
    if creature.original_buyer == Pubkey::default() {
        creature.original_buyer = player.authority;
    }
    player.carrying = Some(Carried {
        creature,
        from_base: player.base_idx,
        from_pedestal: u8::MAX,
        kind: CarryKind::Bought,
    });
    player.deposit_crossing_creature_id = None;
    room.conveyor[index] = None;
    Ok(())
}
