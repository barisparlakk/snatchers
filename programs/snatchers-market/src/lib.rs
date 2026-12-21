//! Snatchers L1 Metaplex Core NFT marketplace program.
//!
//! Note: `pnpm build:program` prints 3 "Stack offset exceeded" messages from unused `mpl-core`
//! helpers (`registry_records_to_plugin_list`, `Asset::deserialize`, `Collection::deserialize`).
//! On-chain instructions must only use `BaseAssetV1` and `TransferV1CpiBuilder`, never
//! `Asset::deserialize` or `Collection::deserialize`, so those helpers are stripped by LTO.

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

    pub fn buy_listing(ctx: Context<BuyListing>, expected_price_lamports: u64) -> Result<()> {
        instructions::buy_listing::handle(ctx, expected_price_lamports)
    }

    pub fn cancel_listing(ctx: Context<CancelListing>) -> Result<()> {
        instructions::cancel_listing::handle(ctx)
    }
}
