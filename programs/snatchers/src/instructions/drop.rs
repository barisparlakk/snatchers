use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{PointPx, BASES, BELT_LENGTH_PX, BELT_START_PX},
    errors::SnatchersError,
    instructions::{
        crank_tick::belt_position,
        move_player::{inside_base, running_slot},
        raid::{restore_stolen, settle_pair, validate_rival},
    },
    state::{Base, BeltItem, CarryKind, PlayerState, Room, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

#[derive(Accounts, Session)]
pub struct DropCreature<'info> {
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
        seeds = [BASE_SEED, room.key().as_ref(), &[player.base_idx]],
        bump,
        has_one = room @ SnatchersError::InvalidRoomAccounts,
        constraint = base.owner == player.authority @ SnatchersError::NotOwner
    )]
    pub base: Box<Account<'info, Base>>,
    #[account(mut)]
    pub victim_player: Option<Box<Account<'info, PlayerState>>>,
    #[account(mut)]
    pub victim_base: Option<Box<Account<'info, Base>>>,
}

pub fn handle<'info>(ctx: Context<'info, DropCreature<'info>>) -> Result<()> {
    let accounts = ctx.accounts;
    if accounts.payer.key() != accounts.player.authority {
        let valid = accounts.is_valid().map_err(|_| SnatchersError::NotOwner)?;
        require!(valid, SnatchersError::NotOwner);
    }

    let room = &mut accounts.room;
    let player = &mut accounts.player;
    let now = running_slot(room)?;
    let carry = player.carrying.ok_or(SnatchersError::NotCarrying)?;
    let point = PointPx {
        x: player.x,
        y: player.y,
    };
    require!(
        !BASES.iter().any(|base| inside_base(point, base)),
        SnatchersError::NotInRange
    );

    match carry.kind {
        CarryKind::Bought => {
            require!(
                accounts.victim_player.is_none()
                    && accounts.victim_base.is_none()
                    && ctx.remaining_accounts.is_empty(),
                SnatchersError::InvalidRoomAccounts
            );
            let ms_per_slot = room.ms_per_slot;
            // The player paid for this creature, so keep it in hand when the belt is full.
            let slot = room
                .conveyor
                .iter_mut()
                .find(|slot| {
                    slot.is_none_or(|item| belt_position(&item, now, ms_per_slot).is_none())
                })
                .ok_or(SnatchersError::BeltFull)?;
            // The belt stores a horizontal offset from its start. Put the creature on the
            // track at the nearest X and send it toward the farther end.
            let position = point
                .x
                .saturating_sub(BELT_START_PX.x)
                .min(BELT_LENGTH_PX - 1);
            *slot = Some(BeltItem {
                creature: carry.creature,
                spawn_slot: now,
                position,
                from_right: position > BELT_LENGTH_PX / 2,
            });
        }
        CarryKind::Stolen => {
            let victim = accounts
                .victim_player
                .as_mut()
                .ok_or(SnatchersError::InvalidRoomAccounts)?;
            let victim_base = accounts
                .victim_base
                .as_mut()
                .ok_or(SnatchersError::InvalidRoomAccounts)?;
            require!(
                carry.from_base != player.base_idx,
                SnatchersError::InvalidRoomAccounts
            );
            validate_rival(room, carry.from_base, victim, victim_base)?;
            settle_pair(
                room,
                (player, &accounts.base),
                (victim, victim_base),
                now,
                ctx.remaining_accounts,
            )?;
            restore_stolen(victim_base, carry)?;
        }
    }
    player.carrying = None;
    player.deposit_crossing_creature_id = None;
    Ok(())
}
