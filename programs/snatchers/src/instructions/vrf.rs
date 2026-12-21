use std::collections::BTreeSet;

use anchor_lang::{prelude::*, solana_program::sysvar::SysvarId, Discriminator};
use ephemeral_rollups_sdk::{
    anchor::{vrf, vrf_callback},
    vrf::{
        consts::{program_identity_pubkey, DEFAULT_EPHEMERAL_QUEUE, VRF_PROGRAM_ID},
        instructions::{create_request_randomness_ix_const, RequestRandomnessParams},
        types::SerializableAccountMeta,
    },
};
use hydra_api::instruction::SchedMeta;

use crate::{
    constants::{
        ms_to_slots, MUTATIONS, MUTATION_TOTAL_CHANCE_BPS, RARITIES, RARITY_TOTAL_CHANCE_BPS,
        SPECIES, SPECIES_TOTAL_SPAWN_WEIGHT,
    },
    errors::SnatchersError,
    state::{PendingRoll, Room, RoomState, ROOM_SEED},
};

/// The oracle normally answers within a second. Ask again when a request has been open this
/// long, so one lost callback can't leave the belt empty for the rest of the round.
const VRF_RETRY_MS: u64 = 15_000;

const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);

#[vrf]
#[derive(Accounts)]
pub struct VrfAccounts<'info> {
    /// CHECK: The fixed fee-exempt queue for requests made from the ER.
    #[account(mut, address = DEFAULT_EPHEMERAL_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
    /// CHECK: MagicBlock requires a signed payer meta even on the fee-exempt queue.
    /// The same program identity PDA signs both metas. It stays read-only: the ER rejects
    /// a writable account that is not delegated, and the VRF program only checks the
    /// payer's signature (it charges nothing on the ephemeral queue).
    #[account(address = PROGRAM_IDENTITY)]
    pub program_identity: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct VrfCallback<'info> {
    #[account(mut, seeds = [ROOM_SEED, &room.id.to_le_bytes()], bump)]
    pub room: Box<Account<'info, Room>>,
}

pub(super) fn scheduled_metas() -> [SchedMeta; 5] {
    [
        SchedMeta::writable(DEFAULT_EPHEMERAL_QUEUE.to_bytes()),
        SchedMeta::readonly(PROGRAM_IDENTITY.to_bytes()),
        SchedMeta::readonly(VRF_PROGRAM_ID.to_bytes()),
        SchedMeta::readonly(SlotHashes::id().to_bytes()),
        SchedMeta::readonly(System::id().to_bytes()),
    ]
}

pub(super) fn request_next_roll<'info>(
    room: &mut Account<'info, Room>,
    now: u64,
    mut accounts: &'info [AccountInfo<'info>],
) -> Result<()> {
    require!(
        accounts.is_empty() || accounts.len() == 5,
        SnatchersError::InvalidRoomAccounts
    );
    let retry_slots = ms_to_slots(VRF_RETRY_MS, u64::from(room.ms_per_slot));
    if accounts.is_empty()
        || room.pending_roll.is_some()
        || (room.vrf_request_pending && now < room.vrf_request_slot.saturating_add(retry_slots))
        || room.next_spawn_slot >= room.end_slot
    {
        return Ok(());
    }
    let vrf = VrfAccounts::try_accounts(
        &crate::ID,
        &mut accounts,
        &[],
        &mut VrfAccountsBumps::default(),
        &mut BTreeSet::new(),
    )?;
    let mut caller_seed = [0; 32];
    caller_seed[..8].copy_from_slice(&room.id.to_le_bytes());
    caller_seed[8..12].copy_from_slice(&room.next_creature_seq.to_le_bytes());
    // A repeated request for the same creature needs its own seed.
    caller_seed[12..20].copy_from_slice(&now.to_le_bytes());
    let mut ix = create_request_randomness_ix_const(
        RequestRandomnessParams {
            payer: PROGRAM_IDENTITY,
            oracle_queue: DEFAULT_EPHEMERAL_QUEUE,
            callback_program_id: crate::ID,
            callback_discriminator: crate::instruction::VrfCallback::DISCRIMINATOR.to_vec(),
            accounts_metas: Some(vec![SerializableAccountMeta {
                pubkey: room.key(),
                is_signer: false,
                is_writable: true,
            }]),
            caller_seed,
            ..Default::default()
        },
        PROGRAM_IDENTITY,
    );
    // The SDK marks the payer writable; the ER only accepts it read-only (see VrfAccounts).
    ix.accounts[0] = AccountMeta::new_readonly(PROGRAM_IDENTITY, true);
    vrf.invoke_signed_vrf(&vrf.program_identity.to_account_info(), &ix)?;
    room.vrf_request_pending = true;
    room.vrf_request_slot = now;
    Ok(())
}

/// Fills the next roll. After a retry two answers can arrive. Both are verified randomness, so
/// the first one wins and the second is ignored.
pub fn callback(ctx: Context<VrfCallback>, randomness: [u8; 32]) -> Result<()> {
    let room = &mut ctx.accounts.room;
    if room.state == RoomState::Running
        && room.vrf_request_pending
        && Clock::get()?.slot < room.end_slot
    {
        room.pending_roll = Some(randomness_to_roll(randomness));
        room.vrf_request_pending = false;
    }
    Ok(())
}

fn randomness_to_roll(randomness: [u8; 32]) -> PendingRoll {
    // Disjoint 64-bit samples keep the three configured draws independent.
    let species_roll = u64::from_le_bytes(randomness[0..8].try_into().unwrap());
    let rarity_roll = u64::from_le_bytes(randomness[8..16].try_into().unwrap());
    let mutation_roll = u64::from_le_bytes(randomness[16..24].try_into().unwrap());
    PendingRoll {
        species: choose_weighted(
            (species_roll % u64::from(SPECIES_TOTAL_SPAWN_WEIGHT)) as u32,
            SPECIES.iter().map(|item| u32::from(item.spawn_weight)),
        ),
        rarity: choose_weighted(
            (rarity_roll % u64::from(RARITY_TOTAL_CHANCE_BPS)) as u32,
            RARITIES.iter().map(|item| u32::from(item.chance_bps)),
        ),
        mutation: choose_weighted(
            (mutation_roll % u64::from(MUTATION_TOTAL_CHANCE_BPS)) as u32,
            MUTATIONS.iter().map(|item| u32::from(item.chance_bps)),
        ),
    }
}

fn choose_weighted(mut roll: u32, weights: impl Iterator<Item = u32>) -> u8 {
    for (index, weight) in weights.enumerate() {
        if roll < weight {
            return index as u8;
        }
        roll -= weight;
    }
    unreachable!("generated weights must sum to the configured total");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{MUTATION_COUNT, RARITY_COUNT, SPECIES_COUNT};

    const ROLLS: u32 = 20_000;

    #[test]
    fn deterministic_samples_match_game_config() {
        let mut species = [0; SPECIES_COUNT];
        let mut rarities = [0; RARITY_COUNT];
        let mut mutations = [0; MUTATION_COUNT];
        let mut seed = 0x123456789abcdef0u64;
        for _ in 0..ROLLS {
            let mut input = [0; 32];
            for sample in input.chunks_exact_mut(8) {
                // SplitMix64 provides a repeatable test input stream.
                seed = seed.wrapping_add(0x9e3779b97f4a7c15);
                let mixed = (seed ^ (seed >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
                let mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d049bb133111eb);
                sample.copy_from_slice(&(mixed ^ (mixed >> 31)).to_le_bytes());
            }
            let roll = randomness_to_roll(input);
            species[usize::from(roll.species)] += 1;
            rarities[usize::from(roll.rarity)] += 1;
            mutations[usize::from(roll.mutation)] += 1;
        }
        for (count, item) in species.into_iter().zip(SPECIES) {
            assert_frequency(count, item.spawn_weight, SPECIES_TOTAL_SPAWN_WEIGHT);
        }
        for (count, item) in rarities.into_iter().zip(RARITIES) {
            assert_frequency(count, item.chance_bps, u32::from(RARITY_TOTAL_CHANCE_BPS));
        }
        for (count, item) in mutations.into_iter().zip(MUTATIONS) {
            assert_frequency(count, item.chance_bps, u32::from(MUTATION_TOTAL_CHANCE_BPS));
        }
    }

    fn assert_frequency(count: u32, weight: u16, total: u32) {
        let p = f64::from(weight) / f64::from(total);
        let mean = f64::from(ROLLS) * p;
        let deviation = (mean * (1.0 - p)).sqrt();
        assert!((f64::from(count) - mean).abs() <= 6.0 * deviation);
    }
}
