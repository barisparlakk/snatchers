//! Snatchers L1 Metaplex Core NFT marketplace program.

use anchor_lang::prelude::*;

pub mod errors;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("6zYuE4cn78CebrK7JYd3nuXL5oornweJQqzF8sfRD867");

#[program]
pub mod snatchers_market {
    use super::*;

    pub fn list(ctx: Context<List>, price_lamports: u64) -> Result<()> {
        instructions::list::handle(ctx, price_lamports)
    }

    pub fn buy_listing(ctx: Context<BuyListing>) -> Result<()> {
        instructions::buy_listing::handle(ctx)
    }

    pub fn cancel_listing(ctx: Context<CancelListing>) -> Result<()> {
        instructions::cancel_listing::handle(ctx)
    }
}
