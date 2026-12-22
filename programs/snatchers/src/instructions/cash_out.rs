use anchor_lang::{prelude::*, system_program};
use mpl_core::{
    accounts::BaseCollectionV1,
    instructions::{
        CreateCollectionV2CpiBuilder, CreateV2CpiBuilder, UpdateCollectionV1CpiBuilder,
    },
    types::{Attribute, Attributes, Plugin, PluginAuthorityPair},
};

use crate::{
    constants::{MUTATIONS, MUTATION_NONE, PEDESTALS_PER_BASE, RARITIES, SPECIES},
    errors::SnatchersError,
    state::{Base, Config, CreatureRec, Room, RoomState, CONFIG_SEED, ROOM_SEED},
};

pub const COLLECTION_SEED: &[u8] = b"collection";
pub const COLLECTION_AUTHORITY_SEED: &[u8] = b"collection_authority";
pub const CREATURE_ASSET_SEED: &[u8] = b"creature";
const COLLECTION_NAME: &str = "Snatchers Creatures";
/// `{base}/collection.json` describes the collection and `{base}/creatures/{id}.json` a creature.
const COLLECTION_FILE: &str = "/collection.json";
const MAX_COLLECTION_URI_LEN: usize = 150;

#[derive(Accounts)]
pub struct SetCollection<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump,
        has_one = admin @ SnatchersError::NotOwner
    )]
    pub config: Account<'info, Config>,
    /// CHECK: Created here by Metaplex Core.
    #[account(mut, seeds = [COLLECTION_SEED], bump)]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: Signs for the collection. It holds no data.
    #[account(seeds = [COLLECTION_AUTHORITY_SEED], bump)]
    pub collection_authority: UncheckedAccount<'info>,
    /// CHECK: The address is checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Creates the creature collection, or points an existing one at new metadata.
pub fn set_collection(ctx: Context<SetCollection>, uri: String) -> Result<()> {
    require!(
        uri.len() <= MAX_COLLECTION_URI_LEN
            && uri.starts_with("https://")
            && uri.ends_with(COLLECTION_FILE),
        SnatchersError::InvalidCollection
    );
    let accounts = ctx.accounts;
    let core = accounts.mpl_core_program.to_account_info();
    let collection = accounts.collection.to_account_info();
    let authority = accounts.collection_authority.to_account_info();
    let admin = accounts.admin.to_account_info();
    let system_program = accounts.system_program.to_account_info();
    let collection_seeds: &[&[u8]] = &[COLLECTION_SEED, &[ctx.bumps.collection]];
    let authority_seeds: &[&[u8]] = &[COLLECTION_AUTHORITY_SEED, &[ctx.bumps.collection_authority]];
    if collection.data_is_empty() {
        CreateCollectionV2CpiBuilder::new(&core)
            .collection(&collection)
            .update_authority(Some(&authority))
            .payer(&admin)
            .system_program(&system_program)
            .name(COLLECTION_NAME.to_string())
            .uri(uri)
            .invoke_signed(&[collection_seeds])?;
    } else {
        UpdateCollectionV1CpiBuilder::new(&core)
            .collection(&collection)
            .payer(&admin)
            .authority(Some(&authority))
            .system_program(&system_program)
            .new_uri(uri)
            .invoke_signed(&[authority_seeds])?;
    }
    accounts.config.core_collection = collection.key();
    Ok(())
}

#[derive(Accounts)]
pub struct CashOut<'info> {
    /// Pays for the NFT. It can differ from `owner`, whose guest wallet may be almost empty.
    #[account(mut)]
    pub payer: Signer<'info>,
    /// The player's own wallet. Session keys can't cash out.
    pub owner: Signer<'info>,
    /// CHECK: Any wallet. The owner signs, so they choose who receives the NFT.
    pub recipient: UncheckedAccount<'info>,
    #[account(
        seeds = [ROOM_SEED, &room.id.to_le_bytes()],
        bump,
        constraint = room.state == RoomState::Ended @ SnatchersError::RoundNotEnded
    )]
    pub room: Box<Account<'info, Room>>,
    #[account(
        mut,
        has_one = room @ SnatchersError::InvalidRoomAccounts,
        has_one = owner @ SnatchersError::NotOwner
    )]
    pub base: Box<Account<'info, Base>>,
    #[account(seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    /// CHECK: The address is checked, and Metaplex Core checks the account.
    #[account(
        mut,
        address = config.core_collection @ SnatchersError::InvalidCollection,
        owner = mpl_core::ID @ SnatchersError::InvalidCollection
    )]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: Signs for the collection. It holds no data.
    #[account(seeds = [COLLECTION_AUTHORITY_SEED], bump)]
    pub collection_authority: UncheckedAccount<'info>,
    /// CHECK: `cash_out` derives this address from the creature id. Metaplex Core creates it.
    #[account(mut)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: The address is checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct CreatureCashedOut {
    pub room: Pubkey,
    pub creature_id: u64,
    pub owner: Pubkey,
    pub recipient: Pubkey,
    pub asset: Pubkey,
}

/// Turns a creature on the player's pedestal into a Metaplex Core NFT after the round. The room
/// must be back on L1. The creature leaves the pedestal, so it can't be minted twice.
pub fn cash_out(ctx: Context<CashOut>, pedestal_idx: u8) -> Result<()> {
    let accounts = ctx.accounts;
    let index = usize::from(pedestal_idx);
    require!(index < PEDESTALS_PER_BASE, SnatchersError::InvalidPedestal);
    let creature = accounts.base.pedestals[index]
        .take()
        .ok_or(SnatchersError::EmptyPedestal)?;

    let id = creature.id.to_le_bytes();
    let (asset, asset_bump) = Pubkey::find_program_address(&[CREATURE_ASSET_SEED, &id], &crate::ID);
    require_keys_eq!(
        accounts.asset.key(),
        asset,
        SnatchersError::InvalidRoomAccounts
    );

    let collection = accounts.collection.to_account_info();
    let collection_uri = BaseCollectionV1::from_bytes(&collection.try_borrow_data()?)
        .map_err(|_| SnatchersError::InvalidCollection)?
        .uri;
    let base_uri = collection_uri
        .strip_suffix(COLLECTION_FILE)
        .ok_or(SnatchersError::InvalidCollection)?;

    let asset_seeds: &[&[u8]] = &[CREATURE_ASSET_SEED, &id, &[asset_bump]];
    // Creature ids are public, so anyone can send lamports to this address. Metaplex Core can't
    // create an account that already holds some.
    let prefunded = accounts.asset.lamports();
    if prefunded > 0 && accounts.asset.owner == &system_program::ID {
        system_program::transfer(
            CpiContext::new_with_signer(
                system_program::ID,
                system_program::Transfer {
                    from: accounts.asset.to_account_info(),
                    to: accounts.payer.to_account_info(),
                },
                &[asset_seeds],
            ),
            prefunded,
        )?;
    }

    CreateV2CpiBuilder::new(&accounts.mpl_core_program.to_account_info())
        .asset(&accounts.asset.to_account_info())
        .collection(Some(&collection))
        .authority(Some(&accounts.collection_authority.to_account_info()))
        .payer(&accounts.payer.to_account_info())
        .owner(Some(&accounts.recipient.to_account_info()))
        .system_program(&accounts.system_program.to_account_info())
        .name(creature_name(&creature))
        .uri(format!("{base_uri}/creatures/{}.json", creature.id))
        .plugins(vec![PluginAuthorityPair {
            plugin: Plugin::Attributes(Attributes {
                attribute_list: attributes(&creature, accounts.room.id),
            }),
            authority: None,
        }])
        .invoke_signed(&[
            asset_seeds,
            &[COLLECTION_AUTHORITY_SEED, &[ctx.bumps.collection_authority]],
        ])?;
    emit!(CreatureCashedOut {
        room: accounts.room.key(),
        creature_id: creature.id,
        owner: accounts.owner.key(),
        recipient: accounts.recipient.key(),
        asset,
    });
    Ok(())
}

/// `sprinkle_shark` becomes `Sprinkle Shark`.
fn display_name(key: &str) -> String {
    let words: Vec<String> = key
        .split('_')
        .map(|word| {
            let mut word = word.to_string();
            if let Some(first) = word.get_mut(..1) {
                first.make_ascii_uppercase();
            }
            word
        })
        .collect();
    words.join(" ")
}

/// For example `Gold Toastrat #73`.
fn creature_name(creature: &CreatureRec) -> String {
    let species = display_name(SPECIES[usize::from(creature.species)].key);
    if creature.mutation == MUTATION_NONE {
        return format!("{species} #{}", creature.id);
    }
    let mutation = display_name(MUTATIONS[usize::from(creature.mutation)].key);
    format!("{mutation} {species} #{}", creature.id)
}

/// The names match the `trait_type`s in the off-chain metadata.
fn attributes(creature: &CreatureRec, room_id: u64) -> Vec<Attribute> {
    [
        (
            "Species",
            display_name(SPECIES[usize::from(creature.species)].key),
        ),
        (
            "Rarity",
            display_name(RARITIES[usize::from(creature.rarity)].key),
        ),
        (
            "Mutation",
            display_name(MUTATIONS[usize::from(creature.mutation)].key),
        ),
        ("Creature ID", creature.id.to_string()),
        ("Room ID", room_id.to_string()),
        ("Times Stolen", creature.steal_count.to_string()),
        ("Original Buyer", creature.original_buyer.to_string()),
    ]
    .map(|(key, value)| Attribute {
        key: key.to_string(),
        value,
    })
    .to_vec()
}
