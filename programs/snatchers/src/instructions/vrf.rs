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
        MUTATIONS, MUTATION_TOTAL_CHANCE_BPS, RARITIES, RARITY_TOTAL_CHANCE_BPS, SPECIES,
        SPECIES_TOTAL_SPAWN_WEIGHT,
    },
    errors::SnatchersError,
    state::{PendingRoll, Room, RoomState, ROOM_SEED},
};

const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);

#[vrf]
#[derive(Accounts)]
pub struct VrfAccounts<'info> {
    /// CHECK: The fixed fee-exempt queue for requests made from the ER.
    #[account(mut, address = DEFAULT_EPHEMERAL_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
    /// CHECK: MagicBlock requires a signed payer meta even on the fee-exempt queue.
    /// Use the same program identity PDA for both signer metas.
    #[account(mut, address = PROGRAM_IDENTITY)]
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
        SchedMeta::writable(PROGRAM_IDENTITY.to_bytes()),
        SchedMeta::readonly(VRF_PROGRAM_ID.to_bytes()),
        SchedMeta::readonly(SlotHashes::id().to_bytes()),
        SchedMeta::readonly(System::id().to_bytes()),
    ]
}

pub(super) fn request_next_roll<'info>(
    room: &mut Account<'info, Room>,
    mut accounts: &'info [AccountInfo<'info>],
) -> Result<()> {
    require!(
        accounts.is_empty() || accounts.len() == 5,
        SnatchersError::InvalidRoomAccounts
    );
    if accounts.is_empty()
        || room.pending_roll.is_some()
        || room.vrf_request_pending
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
    let ix = create_request_randomness_ix_const(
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
    vrf.invoke_signed_vrf(&vrf.program_identity.to_account_info(), &ix)?;
    room.vrf_request_pending = true;
    Ok(())
}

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
