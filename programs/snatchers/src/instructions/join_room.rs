use anchor_lang::prelude::*;

use crate::{
    constants::{BASES, STARTING_CASH_MILLI},
    errors::SnatchersError,
    state::{Base, PlayerState, Room, RoomState, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

#[derive(Accounts)]
#[instruction(base_idx: u8)]
pub struct JoinRoom<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        constraint = room.state == RoomState::Lobby && !room.roster_sealed()
            @ SnatchersError::NotInLobby,
        constraint = room.players.iter().filter(|key| **key != Pubkey::default()).count()
            < usize::from(room.max_players) @ SnatchersError::RoomFull,
        constraint = !room.players.contains(&authority.key()) @ SnatchersError::AlreadyJoined,
        constraint = usize::from(base_idx) < BASES.len() @ SnatchersError::InvalidBase,
        constraint = room.players[usize::from(base_idx)] == Pubkey::default()
            @ SnatchersError::BaseOccupied
    )]
    pub room: Box<Account<'info, Room>>,
    #[account(
        init_if_needed,
        payer = authority,
        space = PlayerState::DISCRIMINATOR.len() + PlayerState::INIT_SPACE,
        seeds = [PLAYER_SEED, room.key().as_ref(), authority.key().as_ref()],
        bump
    )]
    pub player: Box<Account<'info, PlayerState>>,
    #[account(
        init_if_needed,
        payer = authority,
        space = Base::DISCRIMINATOR.len() + Base::INIT_SPACE,
        seeds = [BASE_SEED, room.key().as_ref(), &[base_idx]],
        bump
    )]
    pub base: Box<Account<'info, Base>>,
    pub system_program: Program<'info, System>,
}

pub fn handle(ctx: Context<JoinRoom>, base_idx: u8) -> Result<()> {
    let room = &mut ctx.accounts.room;
    let authority = ctx.accounts.authority.key();
    let spawn = BASES[usize::from(base_idx)].spawn;
    room.players[usize::from(base_idx)] = authority;
    ctx.accounts.player.set_inner(PlayerState {
        room: room.key(),
        authority,
        base_idx,
        x: spawn.x,
        y: spawn.y,
        cash: STARTING_CASH_MILLI,
        ..PlayerState::default()
    });
    ctx.accounts.base.set_inner(Base {
        room: room.key(),
        owner: authority,
        ..Base::default()
    });
    Ok(())
}
