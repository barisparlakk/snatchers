//! Snatchers game program.
//!
//! Scaffold only: accounts and instructions arrive with S-04 onwards.

use anchor_lang::prelude::*;

pub mod constants;

declare_id!("DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry");

#[program]
pub mod snatchers {
    use super::*;

    /// Placeholder instruction so the program builds and has an IDL.
    pub fn initialize(_ctx: Context<Initialize>) -> Result<()> {
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize {}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::{Discriminator, InstructionData};

    #[test]
    fn program_id_is_declared() {
        assert_eq!(
            crate::ID.to_string(),
            "DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry"
        );
    }

    #[test]
    fn initialize_data_is_its_discriminator() {
        let data = crate::instruction::Initialize {}.data();
        assert_eq!(data, crate::instruction::Initialize::DISCRIMINATOR);
    }
}
