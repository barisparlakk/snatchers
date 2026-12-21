use anchor_lang::prelude::*;

use crate::{
    constants::{BASE_SLOT_COUNT, CONVEYOR_MAX_VISIBLE_ITEMS, PEDESTALS_PER_BASE},
    errors::SnatchersError,
    instructions::move_player::MAX_MOVES_PER_WINDOW,
};

pub const CONFIG_SEED: &[u8] = b"config";
pub const BOT_AUTHORITY_SEED: &[u8] = b"bot_authority";
pub const ROOM_SEED: &[u8] = b"room";
pub const PLAYER_SEED: &[u8] = b"player";
pub const BASE_SEED: &[u8] = b"base";

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub core_collection: Pubkey,
    pub next_room_id: u64,
    /// Legacy slot retained for deployed Config accounts. Creature IDs are allocated by Room.
    pub next_creature_id: u64,
}

#[account]
#[derive(InitSpace)]
pub struct BotAuthority {
    pub authority: Pubkey,
    pub added_by: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace, Default)]
pub struct Room {
    pub id: u64,
    pub state: RoomState,
    pub max_players: u8,
    pub players: [Pubkey; BASE_SLOT_COUNT],
    pub start_slot: u64,
    pub end_slot: u64,
    pub conveyor: [Option<BeltItem>; CONVEYOR_MAX_VISIBLE_ITEMS],
    pub next_spawn_slot: u64,
    pub pending_roll: Option<PendingRoll>,
    pub tick: u64,
    pub creator: Pubkey,
    pub fill_with_bots: bool,
    pub ms_per_slot: u16,
    pub validator: Pubkey,
    pub delegated_players: u8,
    pub delegated_bases: u8,
    /// True while the room is delegated. The L1 undelegation callback clears it.
    pub delegation_complete: bool,
    pub next_creature_seq: u32,
    /// Shared wall-clock deadline for starting the round from either chain.
    pub delegation_deadline_unix_ts: i64,
    pub last_income_slot: u64,
    /// Fractional milli-cash carried forward per seat, with a denominator of 1000.
    pub income_remainders: [u16; BASE_SLOT_COUNT],
    pub crank_scheduled: bool,
    pub vrf_request_pending: bool,
    /// Slot of the outstanding VRF request. A lost request is sent again after a timeout.
    pub vrf_request_slot: u64,
}

impl Room {
    pub fn roster_sealed(&self) -> bool {
        self.validator != Pubkey::default()
    }

    /// Allocate an ID on the ER using the room ID as the upper 32 bits.
    pub fn allocate_creature_id(&mut self) -> Result<u64> {
        let room_id = u32::try_from(self.id).map_err(|_| SnatchersError::CounterOverflow)?;
        let seq = self.next_creature_seq;
        self.next_creature_seq = seq.checked_add(1).ok_or(SnatchersError::CounterOverflow)?;
        Ok((u64::from(room_id) << 32) | u64::from(seq))
    }

    pub fn occupied_seats(&self) -> u8 {
        self.players
            .iter()
            .enumerate()
            .fold(0, |seats, (index, key)| {
                if *key == Pubkey::default() {
                    seats
                } else {
                    seats | (1 << index)
                }
            })
    }
}

#[derive(
    AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, Default, PartialEq, Eq,
)]
pub enum RoomState {
    #[default]
    Lobby,
    Running,
    Ended,
    Settled,
    Settling,
}

#[account]
#[derive(InitSpace, Default)]
pub struct PlayerState {
    pub room: Pubkey,
    pub authority: Pubkey,
    pub base_idx: u8,
    pub x: u16,
    pub y: u16,
    pub last_move_slot: u64,
    pub moves_in_window: u8,
    pub carrying: Option<Carried>,
    pub cash: u64,
    pub stunned_until_slot: u64,
    pub is_bot: bool,
    pub last_move_sequence: u64,
    pub move_history: [MoveSample; MAX_MOVES_PER_WINDOW],
    /// One-use inward door crossing for this creature ID. Clear when the carry changes,
    /// when the player exits the base, or when deposit consumes it.
    pub deposit_crossing_creature_id: Option<u64>,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, Default)]
pub struct MoveSample {
    pub slot: u64,
    pub distance_px: u16,
}

#[account]
#[derive(InitSpace, Default)]
pub struct Base {
    pub room: Pubkey,
    pub owner: Pubkey,
    pub pedestals: [Option<CreatureRec>; PEDESTALS_PER_BASE],
    pub insured_until_slot: [u64; PEDESTALS_PER_BASE],
    pub lock_until_slot: u64,
    pub lock_ready_slot: u64,
    /// Bit per pedestal kept for its owner while a grabbed creature is carried.
    pub reserved_pedestals: u8,
    /// Commits to L1 since delegation. `deposit` stops at `MAX_SPONSORED_COMMITS`.
    pub commit_count: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub struct CreatureRec {
    pub id: u64,
    pub species: u8,
    pub rarity: u8,
    pub mutation: u8,
    pub price: u32,
    pub income_milli: u32,
    pub original_buyer: Pubkey,
    pub steal_count: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub struct BeltItem {
    pub creature: CreatureRec,
    pub spawn_slot: u64,
    /// Initial horizontal offset in pixels from the start of the belt.
    pub position: u16,
    /// The item rides from right to left, toward the start of the belt.
    pub from_right: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub struct PendingRoll {
    pub species: u8,
    pub rarity: u8,
    pub mutation: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Carried {
    pub creature: CreatureRec,
    pub from_base: u8,
    pub from_pedestal: u8,
    pub kind: CarryKind,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub enum CarryKind {
    Bought,
    Stolen,
}
