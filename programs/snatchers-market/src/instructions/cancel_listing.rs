use anchor_lang::prelude::*;
use mpl_core::{
    accounts::BaseAssetV1,
    instructions::TransferV1CpiBuilder,
    types::{Key as CoreKey, UpdateAuthority},
};

use crate::{
    errors::MarketError,
    state::{Listing, ListingCancelled, LISTING_SEED},
};

#[derive(Accounts)]
pub struct CancelListing<'info> {
    #[account(mut)]
    pub seller: Signer<'info>,

    /// CHECK: Verified to be an mpl-core Collection matching the escrowed asset.
    #[account(
        owner = mpl_core::ID @ MarketError::InvalidCollection,
    )]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: Verified against listing.asset and owned by mpl-core.
    #[account(
        mut,
        address = listing.asset @ MarketError::InvalidAsset,
        owner = mpl_core::ID @ MarketError::InvalidAsset,
    )]
    pub asset: UncheckedAccount<'info>,

    #[account(
        mut,
        close = seller,
        seeds = [LISTING_SEED, asset.key().as_ref()],
        bump = listing.bump,
        has_one = seller @ MarketError::UnauthorizedSeller,
        has_one = asset @ MarketError::InvalidAsset,
    )]
    pub listing: Account<'info, Listing>,

    /// CHECK: Verified against mpl_core::ID.
    #[account(address = mpl_core::ID)]
    pub mpl_core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handle(ctx: Context<CancelListing>) -> Result<()> {
    let asset_info = ctx.accounts.asset.to_account_info();
    let asset_data =
        BaseAssetV1::try_from(&asset_info).map_err(|_| error!(MarketError::InvalidAsset))?;
    require!(
        asset_data.key == CoreKey::AssetV1,
        MarketError::InvalidAsset
    );
    require_keys_eq!(
        asset_data.owner,
        ctx.accounts.listing.key(),
        MarketError::AssetNotEscrowed
    );
    require!(
        asset_data.update_authority == UpdateAuthority::Collection(ctx.accounts.collection.key()),
        MarketError::InvalidCollection
    );

    let asset_key = ctx.accounts.asset.key();
    let signer_seeds: &[&[&[u8]]] = &[&[
        LISTING_SEED,
        asset_key.as_ref(),
        &[ctx.accounts.listing.bump],
    ]];

    TransferV1CpiBuilder::new(&ctx.accounts.mpl_core_program.to_account_info())
        .asset(&asset_info)
        .collection(Some(&ctx.accounts.collection.to_account_info()))
        .payer(&ctx.accounts.seller.to_account_info())
        .authority(Some(&ctx.accounts.listing.to_account_info()))
        .new_owner(&ctx.accounts.seller.to_account_info())
        .system_program(Some(&ctx.accounts.system_program.to_account_info()))
        .invoke_signed(signer_seeds)?;

    emit!(ListingCancelled {
        listing: ctx.accounts.listing.key(),
        seller: ctx.accounts.seller.key(),
        asset: asset_key,
    });

    Ok(())
}
