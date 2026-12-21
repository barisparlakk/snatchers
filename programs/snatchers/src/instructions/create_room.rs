use anchor_lang::prelude::*;

use crate::{
    constants::{MAX_PLAYERS, MIN_PLAYERS},
    errors::SnatchersError,
    state::{Config, Room, CONFIG_SEED, ROOM_SEED},
};

#[derive(Accounts)]
pub struct CreateRoom<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = creator,
        space = Room::DISCRIMINATOR.len() + Room::INIT_SPACE,
        seeds = [ROOM_SEED, &config.next_room_id.to_le_bytes()],
        bump
    )]
    pub room: Box<Account<'info, Room>>,
    pub system_program: Program<'info, System>,
}

pub fn handle(
    ctx: Context<CreateRoom>,
    max_players: u8,
    fill_with_bots: bool,
    ms_per_slot: u16,
) -> Result<()> {
    require!(
        (MIN_PLAYERS..=MAX_PLAYERS).contains(&max_players),
        SnatchersError::InvalidCapacity
    );
    require!(
        (5..=100).contains(&ms_per_slot),
        SnatchersError::SlotDurationOutOfRange
    );

    let config = &mut ctx.accounts.config;
    let id = config.next_room_id;
    require!(u32::try_from(id).is_ok(), SnatchersError::CounterOverflow);
    config.next_room_id = id.checked_add(1).ok_or(SnatchersError::CounterOverflow)?;
    ctx.accounts.room.set_inner(Room {
        id,
        max_players,
        creator: ctx.accounts.creator.key(),
        fill_with_bots,
        ms_per_slot,
        ..Room::default()
    });
    Ok(())
}
