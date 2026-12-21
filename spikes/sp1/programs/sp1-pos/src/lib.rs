//! Minimal Ephemeral Rollup position program for Spike S-SP1.
//!
//! One delegated `Pos` PDA per client authority (`["pos", authority]`),
//! updated at 10 Hz via `move_pos(x, y)` using MagicBlock Session Keys (V2).

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use session_keys::{session_auth_or, Session, SessionError, SessionTokenV2};

declare_id!("HXEbXdRDSEiyDxJ4i1e4527WHrGG4Zaks87CbQydeiZV");

pub const POS_SEED: &[u8] = b"pos";

#[ephemeral]
#[program]
pub mod sp1_pos {
    use super::*;

    /// Create (or reuse) the caller's `Pos` PDA on L1.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let pos = &mut ctx.accounts.pos;
        pos.authority = ctx.accounts.user.key();
        pos.x = 0;
        pos.y = 0;
        pos.seq = 0;
        pos.last_slot = Clock::get()?.slot;
        Ok(())
    }

    /// Delegate the caller's `Pos` PDA from L1 to an Ephemeral Rollup validator.
    /// Pass the validator identity pubkey as `remaining_accounts[0]` (required on localnet,
    /// recommended on devnet to pin the region).
    pub fn delegate(ctx: Context<DelegatePos>) -> Result<()> {
        let authority = {
            let data = ctx.accounts.pda.try_borrow_data()?;
            Pos::try_deserialize(&mut &data[..])?.authority
        };
        require_keys_eq!(authority, ctx.accounts.payer.key(), Sp1Error::Unauthorized);

        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[POS_SEED, authority.as_ref()],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Update `(x, y)` on the Ephemeral Rollup.
    /// Authorized by either the `Pos` authority directly or a valid `SessionTokenV2`.
    #[session_auth_or(
        ctx.accounts.pos.authority.key() == ctx.accounts.payer.key(),
        SessionError::InvalidToken
    )]
    pub fn move_pos(ctx: Context<MovePos>, x: u16, y: u16) -> Result<()> {
        let pos = &mut ctx.accounts.pos;
        pos.x = x;
        pos.y = y;
        pos.seq = pos.seq.saturating_add(1);
        pos.last_slot = Clock::get()?.slot;
        Ok(())
    }

    /// Commit final `Pos` state and undelegate back to L1.
    #[session_auth_or(
        ctx.accounts.pos.authority.key() == ctx.accounts.payer.key(),
        SessionError::InvalidToken
    )]
    pub fn undelegate(ctx: Context<UndelegatePos>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.pos.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + Pos::INIT_SPACE,
        seeds = [POS_SEED, user.key().as_ref()],
        bump
    )]
    pub pos: Account<'info, Pos>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegatePos<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: deserialized manually in the handler and verified via PDA seeds
    /// in the delegate CPI; `UncheckedAccount` is required by `#[delegate]`.
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

#[derive(Accounts, Session)]
pub struct MovePos<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [POS_SEED, pos.authority.key().as_ref()],
        bump
    )]
    pub pos: Account<'info, Pos>,
    #[session(
        signer = payer,
        authority = pos.authority.key()
    )]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

#[commit]
#[derive(Accounts, Session)]
pub struct UndelegatePos<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [POS_SEED, pos.authority.key().as_ref()],
        bump
    )]
    pub pos: Account<'info, Pos>,
    #[session(
        signer = payer,
        authority = pos.authority.key()
    )]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

#[account]
#[derive(InitSpace)]
pub struct Pos {
    pub authority: Pubkey,
    pub x: u16,
    pub y: u16,
    pub seq: u64,
    pub last_slot: u64,
}

#[error_code]
pub enum Sp1Error {
    #[msg("Signer does not match Pos authority")]
    Unauthorized,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pos_space_matches_fields() {
        assert_eq!(Pos::INIT_SPACE, 32 + 2 + 2 + 8 + 8);
    }
}
