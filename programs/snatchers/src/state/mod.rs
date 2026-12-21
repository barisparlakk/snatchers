use anchor_lang::prelude::*;

use crate::{
    constants::{BASE_SLOT_COUNT, CONVEYOR_MAX_VISIBLE_ITEMS, PEDESTALS_PER_BASE},
    instructions::move_player::MAX_MOVES_PER_WINDOW,
};

pub const CONFIG_SEED: &[u8] = b"config";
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
    pub next_creature_id: u64,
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
    pub delegation_complete: bool,
}

impl Room {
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
    pub position: u16,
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
