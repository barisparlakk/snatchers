use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::{
    anchor::commit,
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
};

use crate::{
    errors::SnatchersError,
    instructions::crank_tick,
    state::{Room, RoomState, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

const MAX_SEAT_ACCOUNTS_PER_BATCH: usize = 2;

#[derive(Accounts)]
pub struct EndRound<'info> {
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump
    )]
    pub room: Box<Account<'info, Room>>,
}

pub fn handle<'info>(ctx: Context<'info, EndRound<'info>>) -> Result<()> {
    let room = &mut ctx.accounts.room;
    if room.state == RoomState::Settling {
        return Ok(());
    }
    require!(
        room.state == RoomState::Running,
        SnatchersError::RoundNotRunning
    );
    require!(
        Clock::get()?.slot >= room.end_slot,
        SnatchersError::RoundStillRunning
    );
    crank_tick::advance(
        room,
        ctx.bumps.room,
        room.end_slot,
        false,
        ctx.remaining_accounts,
    )
}

#[commit]
#[derive(Accounts)]
pub struct ReleaseRoomAccounts<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    // Only the room-only batch passes this account as writable in remaining_accounts.
    // Seat batches can still read it after the room has returned to L1.
    #[account(seeds = [ROOM_SEED, &room.id.to_le_bytes()], bump)]
    pub room: Box<Account<'info, Room>>,
}

pub fn settle<'info>(
    ctx: Context<'info, ReleaseRoomAccounts<'info>>,
    player_mask: u8,
    base_mask: u8,
) -> Result<()> {
    require!(
        ctx.accounts.room.state == RoomState::Settling,
        SnatchersError::RoundNotSettling
    );
    release_batch(ctx, player_mask, base_mask)
}

pub fn abort<'info>(
    ctx: Context<'info, ReleaseRoomAccounts<'info>>,
    player_mask: u8,
    base_mask: u8,
) -> Result<()> {
    require_abortable(&ctx.accounts.room)?;
    release_batch(ctx, player_mask, base_mask)
}

fn release_batch<'info>(
    ctx: Context<'info, ReleaseRoomAccounts<'info>>,
    player_mask: u8,
    base_mask: u8,
) -> Result<()> {
    let room = &ctx.accounts.room;
    let targets = ctx.remaining_accounts;
    if player_mask == 0 && base_mask == 0 {
        // Don't require delegation_complete here: a batch whose commit never reached L1 has
        // already cleared it, and must be sent again.
        require_eq!(targets.len(), 1, SnatchersError::InvalidSettlementBatch);
        require_keys_eq!(
            targets[0].key(),
            room.key(),
            SnatchersError::InvalidRoomAccounts
        );
        require!(targets[0].is_writable, SnatchersError::InvalidRoomAccounts);
        // The delegation program requires the L1 callback to restore the committed bytes
        // unchanged, so clear the flag here and let the commit carry it to L1. Once the
        // intent is queued the ER hands the room to the delegation program, which keeps
        // finalize_room from running against the ER copy.
        let mut returning: Room = (***room).clone();
        returning.delegation_complete = false;
        returning.try_serialize(&mut &mut targets[0].try_borrow_mut_data()?[..])?;
    } else {
        require!(
            targets.len() <= MAX_SEAT_ACCOUNTS_PER_BATCH
                && player_mask & !room.delegated_players == 0
                && base_mask & !room.delegated_bases == 0,
            SnatchersError::InvalidSettlementBatch
        );
        validate_seat_keys(room, room.key(), player_mask, base_mask, targets)?;
    }
    for target in targets {
        require!(
            target.is_writable && target.owner == &crate::ID,
            SnatchersError::InvalidRoomAccounts
        );
    }

    // The masks record which accounts were delegated. The L1 owners certify which
    // have returned. Queuing a CPI never consumes the ability to retry a batch.
    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(targets)
    .build_and_invoke()?;
    Ok(())
}

#[derive(Accounts)]
pub struct FinalizeRoom<'info> {
    /// CHECK: Receives the room rent when an expired lobby is closed.
    #[account(mut)]
    pub creator: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        has_one = creator @ SnatchersError::NotOwner
    )]
    pub room: Box<Account<'info, Room>>,
}

pub fn finalize(ctx: Context<FinalizeRoom>) -> Result<()> {
    let room = &mut ctx.accounts.room;
    let close_lobby = room.state == RoomState::Lobby;
    if close_lobby {
        require_abortable(room)?;
    } else {
        require!(
            room.state == RoomState::Settling,
            SnatchersError::RoundNotSettling
        );
    }
    // The room-only release batch clears this flag in the committed data. A partially
    // delegated lobby already lives on L1 and stays read-only on the ER.
    require!(!room.delegation_complete, SnatchersError::SettlementPending);
    validate_seat_keys(
        room,
        room.key(),
        room.delegated_players,
        room.delegated_bases,
        ctx.remaining_accounts,
    )?;
    for target in ctx.remaining_accounts {
        require_keys_eq!(*target.owner, crate::ID, SnatchersError::SettlementPending);
    }

    if close_lobby {
        room.close(ctx.accounts.creator.to_account_info())?;
    } else {
        room.state = RoomState::Ended;
    }
    Ok(())
}

fn require_abortable(room: &Room) -> Result<()> {
    require!(
        room.state == RoomState::Lobby
            && room.roster_sealed()
            && Clock::get()?.unix_timestamp >= room.delegation_deadline_unix_ts,
        SnatchersError::LobbyAbortNotReady
    );
    Ok(())
}

pub(super) fn validate_seat_keys(
    room: &Room,
    room_key: Pubkey,
    player_mask: u8,
    base_mask: u8,
    targets: &[AccountInfo],
) -> Result<()> {
    let expected = seat_account_keys(room, room_key, player_mask, base_mask);
    require_eq!(
        targets.len(),
        expected.len(),
        SnatchersError::InvalidRoomAccounts
    );
    for (account, key) in targets.iter().zip(expected) {
        require_keys_eq!(account.key(), key, SnatchersError::InvalidRoomAccounts);
    }
    Ok(())
}

pub(super) fn seat_account_keys(
    room: &Room,
    room_key: Pubkey,
    player_mask: u8,
    base_mask: u8,
) -> Vec<Pubkey> {
    let mut keys = Vec::with_capacity((player_mask.count_ones() + base_mask.count_ones()) as usize);
    // Supply selected accounts in ascending seat order, player before base.
    for (index, authority) in room.players.iter().enumerate() {
        if player_mask & (1 << index) != 0 {
            keys.push(
                Pubkey::find_program_address(
                    &[PLAYER_SEED, room_key.as_ref(), authority.as_ref()],
                    &crate::ID,
                )
                .0,
            );
        }
        if base_mask & (1 << index) != 0 {
            keys.push(
                Pubkey::find_program_address(
                    &[BASE_SEED, room_key.as_ref(), &[index as u8]],
                    &crate::ID,
                )
                .0,
            );
        }
    }
    keys
}
