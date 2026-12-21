use anchor_lang::prelude::*;
use mpl_core::{
    accounts::BaseAssetV1,
    instructions::TransferV1CpiBuilder,
    types::{Key as CoreKey, UpdateAuthority},
};
use snatchers::state::{Config, CONFIG_SEED};

use crate::{
    errors::MarketError,
    state::{Listing, ListingCreated, LISTING_SEED},
};

#[derive(Accounts)]
pub struct List<'info> {
    #[account(mut)]
    pub seller: Signer<'info>,

    #[account(
        seeds = [CONFIG_SEED],
        bump,
        seeds::program = snatchers::ID,
    )]
    pub config: Account<'info, Config>,

    /// CHECK: Verified against game Config.core_collection and owned by mpl-core.
    #[account(
        address = config.core_collection @ MarketError::InvalidCollection,
        owner = mpl_core::ID @ MarketError::InvalidCollection,
    )]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: Verified to be an mpl-core AssetV1 owned by seller in the configured collection.
    #[account(
        mut,
        owner = mpl_core::ID @ MarketError::InvalidAsset,
    )]
    pub asset: UncheckedAccount<'info>,

    #[account(
        init,
        payer = seller,
        space = Listing::DISCRIMINATOR.len() + Listing::INIT_SPACE,
        seeds = [LISTING_SEED, asset.key().as_ref()],
        bump,
    )]
    pub listing: Account<'info, Listing>,

    /// CHECK: Verified against mpl_core::ID.
    #[account(address = mpl_core::ID)]
    pub mpl_core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handle(ctx: Context<List>, price_lamports: u64) -> Result<()> {
    require!(price_lamports > 0, MarketError::InvalidPrice);
    require!(
        ctx.accounts.config.core_collection != Pubkey::default(),
        MarketError::InvalidCollection
    );

    let asset_info = ctx.accounts.asset.to_account_info();
    let asset_data =
        BaseAssetV1::try_from(&asset_info).map_err(|_| error!(MarketError::InvalidAsset))?;
    require!(
        asset_data.key == CoreKey::AssetV1,
        MarketError::InvalidAsset
    );
    require_keys_eq!(
        asset_data.owner,
        ctx.accounts.seller.key(),
        MarketError::NotAssetOwner
    );
    require!(
        asset_data.update_authority
            == UpdateAuthority::Collection(ctx.accounts.config.core_collection),
        MarketError::AssetNotInCollection
    );

    let clock = Clock::get()?;
    ctx.accounts.listing.set_inner(Listing {
        seller: ctx.accounts.seller.key(),
        asset: ctx.accounts.asset.key(),
        price_lamports,
        created_at: clock.unix_timestamp,
        bump: ctx.bumps.listing,
    });

    TransferV1CpiBuilder::new(&ctx.accounts.mpl_core_program.to_account_info())
        .asset(&asset_info)
        .collection(Some(&ctx.accounts.collection.to_account_info()))
        .payer(&ctx.accounts.seller.to_account_info())
        .authority(Some(&ctx.accounts.seller.to_account_info()))
        .new_owner(&ctx.accounts.listing.to_account_info())
        .system_program(Some(&ctx.accounts.system_program.to_account_info()))
        .invoke()?;

    emit!(ListingCreated {
        listing: ctx.accounts.listing.key(),
        seller: ctx.accounts.seller.key(),
        asset: ctx.accounts.asset.key(),
        price_lamports,
        created_at: clock.unix_timestamp,
    });

    Ok(())
}
