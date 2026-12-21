use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::{anchor::delegate, cpi::DelegateConfig};

use crate::{
    constants::{DEVNET_MS_PER_SLOT, MIN_PLAYERS},
    errors::SnatchersError,
    state::{Room, RoomState, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

pub const LOBBY_DELEGATION_TIMEOUT_SECONDS: i64 = 120;

/// The only validators a room can be delegated to, because the validator decides what is
/// committed to L1. All of them run 10 ms slots, and timers and movement limits depend on that.
const PUBLIC_VALIDATORS: [Pubkey; 3] = [
    // devnet-eu.magicblock.app
    pubkey!("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e"),
    // devnet-us.magicblock.app
    pubkey!("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd"),
    // devnet-as.magicblock.app
    pubkey!("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57"),
];
/// The local rollup's keypair is public, so a deployed build must never accept it.
#[cfg(feature = "local-validator")]
const LOCAL_VALIDATOR: Pubkey = pubkey!("mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev");

#[delegate]
#[derive(Accounts)]
pub struct DelegateRoom<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    /// CHECK: The handler verifies the typed Room before changing its owner.
    #[account(mut, del, owner = crate::ID)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: The validator must match the one selected for the room's other accounts.
    pub validator: UncheckedAccount<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegatePlayer<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        has_one = creator @ SnatchersError::NotOwner,
        constraint = room.state == RoomState::Lobby @ SnatchersError::NotInLobby
    )]
    pub room: Box<Account<'info, Room>>,
    /// CHECK: The CPI verifies the PDA of the player assigned to this seat.
    #[account(mut, del, owner = crate::ID)]
    pub player: UncheckedAccount<'info>,
    /// CHECK: The validator is recorded and checked by the handler.
    pub validator: UncheckedAccount<'info>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateBase<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        has_one = creator @ SnatchersError::NotOwner,
        constraint = room.state == RoomState::Lobby @ SnatchersError::NotInLobby
    )]
    pub room: Box<Account<'info, Room>>,
    /// CHECK: The CPI verifies the base PDA for the occupied seat.
    #[account(mut, del, owner = crate::ID)]
    pub base: UncheckedAccount<'info>,
    /// CHECK: The validator is recorded and checked by the handler.
    pub validator: UncheckedAccount<'info>,
}

pub fn room<'info>(ctx: Context<'info, DelegateRoom<'info>>) -> Result<()> {
    let accounts = ctx.accounts;
    let mut room = Account::<Room>::try_from(&accounts.room)?;
    require_keys_eq!(
        room.creator,
        accounts.creator.key(),
        SnatchersError::NotOwner
    );
    require!(room.state == RoomState::Lobby, SnatchersError::NotInLobby);
    let seats = room.occupied_seats();
    require!(
        seats.count_ones() >= u32::from(MIN_PLAYERS),
        SnatchersError::NotEnoughPlayers
    );
    require!(
        seats == room.delegated_players && seats == room.delegated_bases,
        SnatchersError::IncompleteDelegation
    );
    let config = seal_roster(&mut room, accounts.validator.key())?;
    room.delegation_complete = true;
    room.exit(&crate::ID)?;

    accounts.delegate_room(
        &accounts.creator,
        &[ROOM_SEED, &room.id.to_le_bytes()],
        config,
    )?;
    Ok(())
}

pub fn player(ctx: Context<DelegatePlayer>, base_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = occupied_seat(&accounts.room, base_idx)?;
    let config = seal_roster(&mut accounts.room, accounts.validator.key())?;
    accounts.delegate_player(
        &accounts.creator,
        &[
            PLAYER_SEED,
            accounts.room.key().as_ref(),
            authority.as_ref(),
        ],
        config,
    )?;
    accounts.room.delegated_players |= 1 << base_idx;
    Ok(())
}

pub fn base(ctx: Context<DelegateBase>, base_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    occupied_seat(&accounts.room, base_idx)?;
    let config = seal_roster(&mut accounts.room, accounts.validator.key())?;
    accounts.delegate_base(
        &accounts.creator,
        &[BASE_SEED, accounts.room.key().as_ref(), &[base_idx]],
        config,
    )?;
    accounts.room.delegated_bases |= 1 << base_idx;
    Ok(())
}

fn occupied_seat(room: &Room, base_idx: u8) -> Result<Pubkey> {
    let authority = room
        .players
        .get(usize::from(base_idx))
        .ok_or(SnatchersError::InvalidBase)?;
    require!(*authority != Pubkey::default(), SnatchersError::EmptySeat);
    Ok(*authority)
}

fn seal_roster(room: &mut Room, validator: Pubkey) -> Result<DelegateConfig> {
    require!(
        room.occupied_seats().count_ones() >= u32::from(MIN_PLAYERS),
        SnatchersError::NotEnoughPlayers
    );
    require_known_validator(room, validator)?;
    let now = Clock::get()?.unix_timestamp;
    if !room.roster_sealed() {
        room.validator = validator;
        // L1 starts this timeout, and either chain can read it. Their slots advance independently.
        room.delegation_deadline_unix_ts = now.saturating_add(LOBBY_DELEGATION_TIMEOUT_SECONDS);
    }
    require!(
        now < room.delegation_deadline_unix_ts,
        SnatchersError::LobbyDelegationExpired
    );
    require_keys_eq!(room.validator, validator, SnatchersError::InvalidValidator);
    Ok(DelegateConfig {
        validator: Some(validator),
        ..DelegateConfig::default()
    })
}

fn require_known_validator(room: &Room, validator: Pubkey) -> Result<()> {
    #[cfg(feature = "local-validator")]
    if validator == LOCAL_VALIDATOR {
        return Ok(());
    }
    require!(
        PUBLIC_VALIDATORS.contains(&validator),
        SnatchersError::InvalidValidator
    );
    require_eq!(
        u64::from(room.ms_per_slot),
        DEVNET_MS_PER_SLOT,
        SnatchersError::SlotDurationMismatch
    );
    Ok(())
}
