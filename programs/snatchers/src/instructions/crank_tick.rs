use std::collections::BTreeSet;

use anchor_lang::{prelude::*, InstructionData};
use ephemeral_rollups_sdk::{
    consts::{MAGIC_ACCOUNT_VAULT_ID, MAGIC_PROGRAM_ID},
    crank::hydra::{ephemeral as hydra_cpi, find_ephemeral_crank_pda, CreateArgs},
};
use hydra_api::instruction::{SchedMeta, ScheduledIx};

use crate::{
    constants::{
        calc_creature_income_milli_per_sec, calc_creature_price, ms_to_slots, PointPx,
        BASE_SLOT_COUNT, BELT_LENGTH_PX, BELT_START_PX, CONVEYOR_RIDE_DURATION_MS,
        CONVEYOR_SPAWN_INTERVAL_MS, CRANK_INTERVAL_MS,
    },
    errors::SnatchersError,
    instructions::{
        end_round::{seat_account_keys, validate_seat_keys},
        raid::restore_stolen,
        vrf,
    },
    state::{Base, BeltItem, CarryKind, CreatureRec, PlayerState, Room, RoomState, ROOM_SEED},
};

const CRANK_SEED: [u8; 32] = [0; 32];

#[derive(Accounts)]
pub struct CrankTick<'info> {
    #[account(mut, seeds = [ROOM_SEED, &room.id.to_le_bytes()], bump)]
    pub room: Box<Account<'info, Room>>,
}

#[derive(Accounts)]
pub struct ScheduleCrank<'info> {
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        has_one = creator @ SnatchersError::NotOwner,
        constraint = room.state == RoomState::Running @ SnatchersError::RoundNotRunning
    )]
    pub room: Box<Account<'info, Room>>,
    pub hydra: HydraAccounts<'info>,
}

#[derive(Accounts)]
pub struct HydraAccounts<'info> {
    /// CHECK: The handler checks the Hydra PDA derived from the room sponsor.
    #[account(mut)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: Hydra's ephemeral rent vault.
    #[account(mut, address = MAGIC_ACCOUNT_VAULT_ID)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Used by Hydra to allocate or close the crank.
    #[account(address = MAGIC_PROGRAM_ID, executable)]
    pub magic_program: UncheckedAccount<'info>,
    /// CHECK: The exact Hydra program for the ER.
    #[account(address = hydra_api::ephemeral::ID, executable)]
    pub hydra_program: UncheckedAccount<'info>,
}

impl HydraAccounts<'_> {
    fn validate_crank(&self, room: Pubkey) -> Result<()> {
        let crank = find_ephemeral_crank_pda(&room.to_bytes(), &CRANK_SEED).0;
        require_keys_eq!(self.crank.key(), crank, SnatchersError::InvalidRoomAccounts);
        Ok(())
    }

    fn scheduled_metas(&self) -> [SchedMeta; 4] {
        [
            SchedMeta::writable(self.crank.key().to_bytes()),
            SchedMeta::writable(self.vault.key().to_bytes()),
            SchedMeta::readonly(self.magic_program.key().to_bytes()),
            SchedMeta::readonly(self.hydra_program.key().to_bytes()),
        ]
    }
}

pub fn schedule(ctx: Context<ScheduleCrank>) -> Result<()> {
    let room = &mut ctx.accounts.room;
    let hydra = &ctx.accounts.hydra;
    require!(!room.crank_scheduled, SnatchersError::CrankAlreadyScheduled);
    let now = Clock::get()?.slot;
    require!(now < room.end_slot, SnatchersError::RoundNotRunning);

    let room_key = room.key();
    hydra.validate_crank(room_key)?;
    let seats = room.occupied_seats();
    let mut metas = vec![SchedMeta::writable(room_key.to_bytes())];
    metas.extend(
        seat_account_keys(room, room_key, seats, seats)
            .into_iter()
            .map(|key| SchedMeta::writable(key.to_bytes())),
    );
    // Trigger already marks the crank writable. Match that flag in the scheduled tick
    // so the final tick can cancel the crank and return the sponsor's rent.
    metas.extend(hydra.scheduled_metas());
    metas.extend(vrf::scheduled_metas());

    let interval = ms_to_slots(CRANK_INTERVAL_MS, u64::from(room.ms_per_slot));
    let id = room.id.to_le_bytes();
    let bump = [ctx.bumps.room];
    hydra_cpi::create(
        &room.to_account_info(),
        &hydra.crank.to_account_info(),
        &hydra.vault.to_account_info(),
        &hydra.magic_program.to_account_info(),
        &CreateArgs {
            seed: CRANK_SEED,
            authority: room_key.to_bytes(),
            start_slot: now.saturating_add(interval).min(room.end_slot),
            interval_slots: interval,
            remaining: 0,
            priority_tip: 0,
            // The bell with six stolen carries used about 150,000 before the Hydra cancel.
            cu_limit: 400_000,
            scheduled: &[ScheduledIx {
                program_id: crate::ID.to_bytes(),
                metas: &metas,
                data: crate::instruction::CrankTick {}.data().as_slice(),
            }],
        },
        &[&[ROOM_SEED, &id, &bump]],
    )?;
    room.crank_scheduled = true;
    Ok(())
}

pub fn handle<'info>(ctx: Context<'info, CrankTick<'info>>) -> Result<()> {
    let room = &mut ctx.accounts.room;
    if matches!(
        room.state,
        RoomState::Settling | RoomState::Ended | RoomState::Settled
    ) {
        return Ok(());
    }
    require!(
        room.state == RoomState::Running,
        SnatchersError::RoundNotRunning
    );
    let slot = Clock::get()?.slot.min(room.end_slot);
    advance(room, ctx.bumps.room, slot, true, ctx.remaining_accounts)
}

pub(super) fn advance<'info>(
    room: &mut Account<'info, Room>,
    bump: u8,
    slot: u64,
    allow_vrf: bool,
    accounts: &'info [AccountInfo<'info>],
) -> Result<()> {
    let seats = room.occupied_seats();
    let (seat_accounts, extras) = accounts
        .split_at_checked(2 * seats.count_ones() as usize)
        .ok_or(SnatchersError::InvalidRoomAccounts)?;
    // Extra accounts are the optional four Hydra accounts followed by the optional
    // five VRF accounts. Their distinct lengths let keepers pass either group.
    let (hydra, vrf) = match extras.len() {
        0 => (extras, extras),
        4 if room.crank_scheduled => (extras, &[][..]),
        5 if allow_vrf => (&[][..], extras),
        9 if room.crank_scheduled && allow_vrf => extras.split_at(4),
        _ => return err!(SnatchersError::InvalidRoomAccounts),
    };
    settle_seats(room, slot, 0, seat_accounts)?;

    let ms_per_slot = room.ms_per_slot;
    for item in room.conveyor.iter_mut() {
        if item.is_some_and(|item| belt_position(&item, slot, ms_per_slot).is_none()) {
            *item = None;
        }
    }

    if slot == room.end_slot {
        return_carries(seats, seat_accounts)?;
        if room.crank_scheduled {
            cancel(room, bump, hydra)?;
        }
        room.pending_roll = None;
        room.vrf_request_pending = false;
        room.state = RoomState::Settling;
    } else {
        spawn(room, slot)?;
        vrf::request_next_roll(room, slot, vrf)?;
    }
    Ok(())
}

fn return_carries<'info>(seats: u8, accounts: &'info [AccountInfo<'info>]) -> Result<()> {
    for pair in accounts.chunks_exact(2) {
        let mut player = Account::<PlayerState>::try_from(&pair[0])?;
        if player.carrying.is_none() && player.deposit_crossing_creature_id.is_none() {
            continue;
        }
        if let Some(carry) = player
            .carrying
            .filter(|carry| carry.kind == CarryKind::Stolen)
        {
            require!(
                usize::from(carry.from_base) < BASE_SLOT_COUNT
                    && carry.from_base != player.base_idx,
                SnatchersError::InvalidRoomAccounts
            );
            let victim_bit = 1 << carry.from_base;
            require!(seats & victim_bit != 0, SnatchersError::InvalidRoomAccounts);
            let victim_position = (seats & (victim_bit - 1)).count_ones() as usize;
            let mut victim = Account::<Base>::try_from(&accounts[victim_position * 2 + 1])?;
            restore_stolen(&mut victim, carry)?;
            victim.exit(&crate::ID)?;
        } else if let Some(carry) = player.carrying {
            // Income is already settled. Preserve the carry's bank value without
            // occupying a pedestal reserved for another player's return.
            let mut base = Account::<Base>::try_from(&pair[1])?;
            if let Some(index) = base
                .pedestals
                .iter()
                .enumerate()
                .position(|(i, slot)| slot.is_none() && base.reserved_pedestals & (1 << i) == 0)
            {
                base.pedestals[index] = Some(carry.creature);
                base.exit(&crate::ID)?;
            } else {
                let c = carry.creature;
                let value = crate::constants::calc_creature_bank_value_milli(
                    c.species, c.rarity, c.mutation,
                );
                player.cash = player
                    .cash
                    .checked_add(value)
                    .ok_or(SnatchersError::CounterOverflow)?;
            }
        }
        player.carrying = None;
        player.deposit_crossing_creature_id = None;
        player.exit(&crate::ID)?;
    }
    Ok(())
}

// Room has one income cursor. Settle the caller's explicit seats first, then
// settle every other seat before advancing the cursor or changing a pedestal.
pub(super) fn settle_seats<'info>(
    room: &mut Account<'info, Room>,
    slot: u64,
    explicit_seats: u8,
    accounts: &'info [AccountInfo<'info>],
) -> Result<()> {
    let room_key = room.key();
    let seats = room.occupied_seats() & !explicit_seats;
    validate_seat_keys(room, room_key, seats, seats, accounts)?;

    for (player_info, base_info) in accounts.chunks_exact(2).map(|pair| (&pair[0], &pair[1])) {
        require!(
            player_info.is_writable && base_info.is_writable,
            SnatchersError::InvalidRoomAccounts
        );
        let mut player = Account::<PlayerState>::try_from(player_info)?;
        let mut base = Account::<Base>::try_from(base_info)?;
        let index = usize::from(player.base_idx);
        require!(
            player.room == room_key
                && base.room == room_key
                && base.owner == player.authority
                && room.players.get(index) == Some(&player.authority),
            SnatchersError::InvalidRoomAccounts
        );

        let previous_cash = player.cash;
        accrue_income(room, &mut player, &base, slot);
        if player.cash != previous_cash {
            player.exit(&crate::ID)?;
        }

        let mut expired = expire_timer(&mut base.lock_until_slot, slot);
        for timer in &mut base.insured_until_slot {
            expired |= expire_timer(timer, slot);
        }
        if expired {
            base.exit(&crate::ID)?;
        }
    }
    if slot > room.last_income_slot.max(room.start_slot) {
        room.last_income_slot = slot;
        room.tick = slot.saturating_sub(room.start_slot)
            / ms_to_slots(CRANK_INTERVAL_MS, u64::from(room.ms_per_slot));
    }
    Ok(())
}

pub(super) fn accrue_income(room: &mut Room, player: &mut PlayerState, base: &Base, slot: u64) {
    let elapsed = slot.saturating_sub(room.last_income_slot.max(room.start_slot));
    if elapsed == 0 {
        return;
    }
    let index = usize::from(player.base_idx);
    let rate: u64 = base
        .pedestals
        .iter()
        .flatten()
        .map(|creature| u64::from(creature.income_milli))
        .sum();
    let accrued = rate
        .saturating_mul(elapsed.saturating_mul(u64::from(room.ms_per_slot)))
        .saturating_add(u64::from(room.income_remainders[index]));
    room.income_remainders[index] = (accrued % 1000) as u16;
    player.cash = player.cash.saturating_add(accrued / 1000);
}

pub(super) fn belt_position(item: &BeltItem, slot: u64, ms_per_slot: u16) -> Option<PointPx> {
    let ride_slots = ms_to_slots(CONVEYOR_RIDE_DURATION_MS, u64::from(ms_per_slot));
    let elapsed = slot.saturating_sub(item.spawn_slot).min(ride_slots);
    let travelled = (elapsed * u64::from(BELT_LENGTH_PX) / ride_slots) as u16;
    let offset = if item.from_right {
        item.position.checked_sub(travelled)?
    } else {
        item.position
            .checked_add(travelled)
            .filter(|offset| *offset < BELT_LENGTH_PX)?
    };
    Some(PointPx {
        x: BELT_START_PX.x + offset,
        y: BELT_START_PX.y,
    })
}

fn expire_timer(timer: &mut u64, slot: u64) -> bool {
    if *timer > 0 && *timer <= slot {
        *timer = 0;
        return true;
    }
    false
}

fn spawn(room: &mut Account<Room>, slot: u64) -> Result<()> {
    if slot < room.next_spawn_slot {
        return Ok(());
    }
    let Some(roll) = room.pending_roll else {
        return Ok(());
    };
    let Some(index) = room.conveyor.iter().position(Option::is_none) else {
        return Ok(());
    };

    // Creatures start at the center and alternate sides, so no seat is favored. Even
    // spawns ride right and odd ones left.
    let from_right = room.next_creature_seq % 2 == 1;
    room.conveyor[index] = Some(BeltItem {
        spawn_slot: slot,
        position: BELT_LENGTH_PX / 2,
        from_right,
        creature: CreatureRec {
            id: room.allocate_creature_id()?,
            species: roll.species,
            rarity: roll.rarity,
            mutation: roll.mutation,
            price: calc_creature_price(roll.species, roll.rarity),
            income_milli: calc_creature_income_milli_per_sec(
                roll.species,
                roll.rarity,
                roll.mutation,
            ),
            original_buyer: Pubkey::default(),
            steal_count: 0,
        },
    });
    room.pending_roll = None;
    room.next_spawn_slot = slot.saturating_add(ms_to_slots(
        CONVEYOR_SPAWN_INTERVAL_MS,
        u64::from(room.ms_per_slot),
    ));
    Ok(())
}

fn cancel<'info>(
    room: &mut Account<'info, Room>,
    bump: u8,
    mut accounts: &'info [AccountInfo<'info>],
) -> Result<()> {
    let hydra = HydraAccounts::try_accounts(
        &crate::ID,
        &mut accounts,
        &[],
        &mut HydraAccountsBumps::default(),
        &mut BTreeSet::new(),
    )?;
    require!(accounts.is_empty(), SnatchersError::InvalidRoomAccounts);
    hydra.validate_crank(room.key())?;
    // The bell must ring even if the crank is already gone.
    if hydra.crank.owner != &hydra_api::ephemeral::ID || hydra.crank.data_is_empty() {
        room.crank_scheduled = false;
        return Ok(());
    }
    let sponsor = room.to_account_info();
    hydra_cpi::cancel(
        &sponsor,
        &hydra.crank.to_account_info(),
        &sponsor,
        &hydra.vault.to_account_info(),
        &hydra.magic_program.to_account_info(),
        &[&[ROOM_SEED, &room.id.to_le_bytes(), &[bump]]],
    )?;
    room.crank_scheduled = false;
    Ok(())
}
