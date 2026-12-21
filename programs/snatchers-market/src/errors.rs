use anchor_lang::prelude::*;

#[error_code]
pub enum MarketError {
    #[msg("Listing price must be greater than zero")]
    InvalidPrice,
    #[msg("Invalid Metaplex Core asset account")]
    InvalidAsset,
    #[msg("Invalid Metaplex Core collection account")]
    InvalidCollection,
    #[msg("The seller does not own this asset")]
    NotAssetOwner,
    #[msg("The asset does not belong to the Snatchers collection")]
    AssetNotInCollection,
    #[msg("The buyer cannot be the same as the seller")]
    BuyerIsSeller,
    #[msg("The signer is not the listing seller")]
    UnauthorizedSeller,
    #[msg("The seller account does not match the listing")]
    InvalidSeller,
    #[msg("The asset is not held in the listing escrow")]
    AssetNotEscrowed,
    #[msg("The listing price does not match the buyer's expected price")]
    PriceMismatch,
}
