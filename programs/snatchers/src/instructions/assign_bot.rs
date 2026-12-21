use anchor_lang::prelude::*;

use crate::{
    constants::{BASES, STARTING_CASH_MILLI},
    errors::SnatchersError,
    state::{
        Base, BotAuthority, Config, PlayerState, Room, RoomState, BASE_SEED, BOT_AUTHORITY_SEED,
        CONFIG_SEED, PLAYER_SEED, ROOM_SEED,
    },
};

#[derive(Accounts)]
#[instruction(authority: Pubkey)]
pub struct AddBotAuthority<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump,
        has_one = admin @ SnatchersError::NotOwner
    )]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = admin,
        space = BotAuthority::DISCRIMINATOR.len() + BotAuthority::INIT_SPACE,
        seeds = [BOT_AUTHORITY_SEED, authority.as_ref()],
        bump
    )]
    pub bot_authority: Account<'info, BotAuthority>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RemoveBotAuthority<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump,
        has_one = admin @ SnatchersError::NotOwner
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        close = admin,
        seeds = [BOT_AUTHORITY_SEED, bot_authority.authority.as_ref()],
        bump = bot_authority.bump
    )]
    pub bot_authority: Account<'info, BotAuthority>,
}

#[derive(Accounts)]
#[instruction(base_idx: u8)]
pub struct AssignBot<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        seeds = [BOT_AUTHORITY_SEED, authority.key().as_ref()],
        bump = bot_authority.bump,
        has_one = authority @ SnatchersError::NotOwner
    )]
    pub bot_authority: Account<'info, BotAuthority>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        constraint = room.fill_with_bots @ SnatchersError::BotsDisabled,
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

pub fn add_bot_authority(ctx: Context<AddBotAuthority>, authority: Pubkey) -> Result<()> {
    require!(
        authority != Pubkey::default(),
        SnatchersError::InvalidBotAuthority
    );
    ctx.accounts.bot_authority.set_inner(BotAuthority {
        authority,
        added_by: ctx.accounts.admin.key(),
        bump: ctx.bumps.bot_authority,
    });
    Ok(())
}

pub fn remove_bot_authority(_ctx: Context<RemoveBotAuthority>) -> Result<()> {
    Ok(())
}

pub fn assign_bot(ctx: Context<AssignBot>, base_idx: u8) -> Result<()> {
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
        is_bot: true,
        ..PlayerState::default()
    });
    ctx.accounts.base.set_inner(Base {
        room: room.key(),
        owner: authority,
        ..Base::default()
    });
    Ok(())
}
