use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::{
    anchor::commit,
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
};
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{calc_creature_bank_value_milli, PointPx, BASES, INSURANCE_PAYOUT_BANK_VALUE_BPS},
    errors::SnatchersError,
    instructions::{
        crank_tick::{accrue_income, settle_seats},
        move_player::{inside_base, running_slot},
        raid::{reserved_slot, settle_pair, validate_rival},
    },
    state::{
        Base, Carried, CarryKind, CreatureRec, PlayerState, Room, BASE_SEED, PLAYER_SEED, ROOM_SEED,
    },
};

/// The ER rejects commit 11 of an account in one delegation unless a fee vault pays for it.
/// The final commit-and-undelegate still works past this limit.
pub const MAX_SPONSORED_COMMITS: u8 = 10;

#[commit]
#[derive(Accounts, Session)]
pub struct Deposit<'info> {
    #[account(mut)]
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
    pub victim_player: Option<Box<Account<'info, PlayerState>>>,
    #[account(mut)]
    pub victim_base: Option<Box<Account<'info, Base>>>,
}

#[event]
pub struct CreatureStolen {
    pub room: Pubkey,
    pub creature_id: u64,
    pub from_base: u8,
    pub to_base: u8,
    pub thief: Pubkey,
    pub victim: Pubkey,
    pub steal_count: u8,
    /// This transaction also commits both bases to L1. When false, the steal reaches L1 with
    /// a later commit or at settlement.
    pub committed: bool,
}

pub fn handle<'info>(ctx: Context<'info, Deposit<'info>>) -> Result<()> {
    let accounts = ctx.accounts;
    if accounts.payer.key() != accounts.player.authority {
        let valid = accounts.is_valid().map_err(|_| SnatchersError::NotOwner)?;
        require!(valid, SnatchersError::NotOwner);
    }

    let room = &mut accounts.room;
    let player = &mut accounts.player;
    let base = &mut accounts.base;
    let now = running_slot(room)?;
    let carry = player.carrying.ok_or(SnatchersError::NotCarrying)?;
    let own_base = BASES
        .get(usize::from(player.base_idx))
        .ok_or(SnatchersError::InvalidBase)?;
    let position = PointPx {
        x: player.x,
        y: player.y,
    };
    require!(
        player.deposit_crossing_creature_id == Some(carry.creature.id)
            && inside_base(position, own_base),
        SnatchersError::DepositCrossingRequired
    );
    let destination = base
        .pedestals
        .iter()
        .enumerate()
        .position(|(index, pedestal)| {
            pedestal.is_none() && base.reserved_pedestals & (1 << index) == 0
        })
        .ok_or(SnatchersError::NoFreePedestal)?;

    match carry.kind {
        CarryKind::Bought => {
            require!(
                accounts.victim_player.is_none() && accounts.victim_base.is_none(),
                SnatchersError::InvalidRoomAccounts
            );
            accrue_income(room, player, base, now);
            settle_seats(room, now, 1 << player.base_idx, ctx.remaining_accounts)?;
            base.pedestals[destination] = Some(carry.creature);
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
                (player, base),
                (victim, victim_base),
                now,
                ctx.remaining_accounts,
            )?;
            let creature = transfer_stolen(carry, base, destination, victim, victim_base, now)?;

            // Commit both bases or neither, so L1 never shows the creature in two bases.
            let committed = victim_base.commit_count < MAX_SPONSORED_COMMITS
                && base.commit_count < MAX_SPONSORED_COMMITS;
            if committed {
                victim_base.commit_count += 1;
                base.commit_count += 1;
                // The scheduler reads account data during CPI, before Anchor's usual exit.
                victim_base.exit(&crate::ID)?;
                base.exit(&crate::ID)?;
                MagicIntentBundleBuilder::new(
                    accounts.payer.to_account_info(),
                    accounts.magic_context.to_account_info(),
                    accounts.magic_program.to_account_info(),
                )
                .commit(&[victim_base.to_account_info(), base.to_account_info()])
                .build_and_invoke()?;
            }
            emit!(CreatureStolen {
                room: room.key(),
                creature_id: creature.id,
                from_base: carry.from_base,
                to_base: player.base_idx,
                thief: player.authority,
                victim: victim.authority,
                steal_count: creature.steal_count,
                committed,
            });
        }
    }
    player.carrying = None;
    player.deposit_crossing_creature_id = None;
    Ok(())
}

fn transfer_stolen(
    carry: Carried,
    base: &mut Base,
    destination: usize,
    victim: &mut PlayerState,
    victim_base: &mut Base,
    now: u64,
) -> Result<CreatureRec> {
    let source = reserved_slot(victim_base, carry)?;
    let mut creature = carry.creature;
    creature.steal_count = creature.steal_count.saturating_add(1);
    if victim_base.insured_until_slot[source] > now {
        let value =
            calc_creature_bank_value_milli(creature.species, creature.rarity, creature.mutation);
        let payout = value * u64::from(INSURANCE_PAYOUT_BANK_VALUE_BPS) / 10_000;
        victim.cash = victim
            .cash
            .checked_add(payout)
            .ok_or(SnatchersError::CounterOverflow)?;
        // One premium pays once. Otherwise two players could trade steals for payouts.
        victim_base.insured_until_slot[source] = 0;
    }
    victim_base.reserved_pedestals &= !(1 << source);
    base.pedestals[destination] = Some(creature);
    Ok(creature)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stolen_transfer_flips_pedestals_and_pays_only_active_insurance() {
        let carry = Carried {
            creature: CreatureRec {
                id: 9,
                species: 1,
                rarity: 1,
                mutation: 1,
                price: 60,
                income_milli: 3600,
                original_buyer: Pubkey::new_unique(),
                steal_count: 2,
            },
            from_base: 1,
            from_pedestal: 2,
            kind: CarryKind::Stolen,
        };
        for (insurance_until, insurance_after, expected_payout) in [(25, 0, 67_200), (20, 20, 0)] {
            let mut base = Base::default();
            let mut victim = PlayerState {
                cash: 120_000,
                ..PlayerState::default()
            };
            let mut victim_base = Base {
                reserved_pedestals: 1 << 2,
                ..Base::default()
            };
            victim_base.insured_until_slot[2] = insurance_until;
            let stolen =
                transfer_stolen(carry, &mut base, 1, &mut victim, &mut victim_base, 20).unwrap();
            assert_eq!(base.pedestals[1], Some(stolen));
            assert_eq!(stolen.id, carry.creature.id);
            assert_eq!(stolen.original_buyer, carry.creature.original_buyer);
            assert_eq!(stolen.steal_count, 3);
            assert_eq!(victim_base.pedestals[2], None);
            assert_eq!(victim_base.reserved_pedestals, 0);
            assert_eq!(victim_base.insured_until_slot[2], insurance_after);
            assert_eq!(victim.cash, 120_000 + expected_payout);
        }
    }
}
