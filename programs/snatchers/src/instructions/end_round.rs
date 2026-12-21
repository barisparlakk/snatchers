use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::{
    anchor::commit,
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
};

use crate::{
    errors::SnatchersError,
    state::{Room, RoomState, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

// Bound each L1 settlement transaction's account list. The full room does not
// fit in one MagicBlock intent, even though the ER instruction fits in one tx.
const ACCOUNTS_PER_INTENT: usize = 4;

#[commit]
#[derive(Accounts)]
pub struct EndRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        constraint = room.state == RoomState::Running @ SnatchersError::RoundNotRunning
    )]
    pub room: Box<Account<'info, Room>>,
}

pub fn handle<'info>(ctx: Context<'info, EndRound<'info>>) -> Result<()> {
    let room = &mut ctx.accounts.room;
    require!(
        Clock::get()?.slot >= room.end_slot,
        SnatchersError::RoundStillRunning
    );
    let room_key = room.key();
    let remaining = ctx.remaining_accounts;
    let occupied = room.occupied_seats().count_ones() as usize;
    require_eq!(
        remaining.len(),
        occupied * 2,
        SnatchersError::InvalidRoomAccounts
    );

    // Supply writable (player, base) pairs in ascending order of occupied base index.
    let mut pairs = remaining.chunks_exact(2);
    for (index, authority) in room.players.iter().enumerate() {
        if *authority == Pubkey::default() {
            continue;
        }
        let pair = pairs.next().ok_or(SnatchersError::InvalidRoomAccounts)?;
        let (player, _) = Pubkey::find_program_address(
            &[PLAYER_SEED, room_key.as_ref(), authority.as_ref()],
            &crate::ID,
        );
        let (base, _) = Pubkey::find_program_address(
            &[BASE_SEED, room_key.as_ref(), &[index as u8]],
            &crate::ID,
        );
        require_commit_account(&pair[0], player)?;
        require_commit_account(&pair[1], base)?;
    }

    room.state = RoomState::Ended;
    room.exit(&crate::ID)?;
    let mut accounts = Vec::with_capacity(1 + remaining.len());
    accounts.extend_from_slice(remaining);
    accounts.push(room.to_account_info());
    for batch in accounts.chunks(ACCOUNTS_PER_INTENT) {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(batch)
        .build_and_invoke()?;
    }
    Ok(())
}

fn require_commit_account(account: &AccountInfo, expected: Pubkey) -> Result<()> {
    require_keys_eq!(account.key(), expected, SnatchersError::InvalidRoomAccounts);
    require_keys_eq!(
        *account.owner,
        crate::ID,
        SnatchersError::InvalidRoomAccounts
    );
    require!(account.is_writable, SnatchersError::InvalidRoomAccounts);
    Ok(())
}
