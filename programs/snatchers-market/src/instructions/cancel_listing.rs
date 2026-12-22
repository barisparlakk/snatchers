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

    /// CHECK: Verified against mpl_core::ID and the asset's collection when the asset is still in escrow.
    pub collection: UncheckedAccount<'info>,

    /// CHECK: Verified against listing.asset; may no longer be owned by mpl-core if burned or reassigned.
    #[account(
        mut,
        address = listing.asset @ MarketError::InvalidAsset,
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
    let listing_key = ctx.accounts.listing.key();
    let asset_key = ctx.accounts.asset.key();

    // A listing without its asset is stale and only gives the deposit back. An asset that can't be
    // read may still be in escrow, so closing the listing would lock it there for good.
    let escrowed_asset = if asset_info.owner != &mpl_core::ID || is_burned(&asset_info)? {
        None
    } else {
        let asset_data =
            BaseAssetV1::try_from(&asset_info).map_err(|_| error!(MarketError::InvalidAsset))?;
        require!(
            asset_data.key == CoreKey::AssetV1,
            MarketError::InvalidAsset
        );
        Some(asset_data).filter(|asset| asset.owner == listing_key)
    };

    let stale = if let Some(asset_data) = escrowed_asset {
        require_keys_eq!(
            *ctx.accounts.collection.owner,
            mpl_core::ID,
            MarketError::InvalidCollection
        );
        require!(
            asset_data.update_authority
                == UpdateAuthority::Collection(ctx.accounts.collection.key()),
            MarketError::InvalidCollection
        );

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
        false
    } else {
        true
    };

    emit!(ListingCancelled {
        listing: listing_key,
        seller: ctx.accounts.seller.key(),
        asset: asset_key,
        stale,
    });

    Ok(())
}

/// Metaplex Core keeps the account of a burned asset, with only this one byte in it.
fn is_burned(asset: &AccountInfo) -> Result<bool> {
    Ok(asset.try_borrow_data()?[..] == [CoreKey::Uninitialized as u8])
}
