use anchor_lang::prelude::*;

pub const LISTING_SEED: &[u8] = b"listing";

#[account]
#[derive(InitSpace)]
pub struct Listing {
    pub seller: Pubkey,
    pub asset: Pubkey,
    pub price_lamports: u64,
    pub created_at: i64,
    pub bump: u8,
}

#[event]
pub struct ListingCreated {
    pub listing: Pubkey,
    pub seller: Pubkey,
    pub asset: Pubkey,
    pub price_lamports: u64,
    pub created_at: i64,
}

#[event]
pub struct ListingSold {
    pub listing: Pubkey,
    pub seller: Pubkey,
    pub buyer: Pubkey,
    pub asset: Pubkey,
    pub price_lamports: u64,
}

#[event]
pub struct ListingCancelled {
    pub listing: Pubkey,
    pub seller: Pubkey,
    pub asset: Pubkey,
    pub stale: bool,
}
