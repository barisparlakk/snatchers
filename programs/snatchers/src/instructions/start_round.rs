use anchor_lang::prelude::*;

use crate::{
    constants::{ms_to_slots, CONVEYOR_SPAWN_INTERVAL_MS, MIN_PLAYERS, ROUND_DURATION_MS},
    errors::SnatchersError,
    instructions::vrf,
    state::{Room, RoomState, ROOM_SEED},
};

#[derive(Accounts)]
pub struct StartRound<'info> {
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        has_one = creator @ SnatchersError::NotOwner,
        constraint = room.state == RoomState::Lobby @ SnatchersError::NotInLobby,
        constraint = room.delegation_complete @ SnatchersError::IncompleteDelegation
    )]
    pub room: Box<Account<'info, Room>>,
}

pub fn handle<'info>(ctx: Context<'info, StartRound<'info>>) -> Result<()> {
    let room = &mut ctx.accounts.room;
    let seats = room.occupied_seats();
    require!(
        seats.count_ones() >= u32::from(MIN_PLAYERS),
        SnatchersError::NotEnoughPlayers
    );
    require!(
        room.roster_sealed() && room.delegated_players == seats && room.delegated_bases == seats,
        SnatchersError::IncompleteDelegation
    );
    let clock = Clock::get()?;
    require!(
        clock.unix_timestamp < room.delegation_deadline_unix_ts,
        SnatchersError::LobbyDelegationExpired
    );
    let now = clock.slot;
    let ms_per_slot = u64::from(room.ms_per_slot);
    room.start_slot = now;
    room.last_income_slot = now;
    room.end_slot = now.saturating_add(ms_to_slots(ROUND_DURATION_MS, ms_per_slot));
    room.next_spawn_slot = now.saturating_add(ms_to_slots(CONVEYOR_SPAWN_INTERVAL_MS, ms_per_slot));
    room.state = RoomState::Running;
    vrf::request_next_roll(room, now, ctx.remaining_accounts)
}
