use std::path::Path;

use anchor_lang::{
    error::ErrorCode,
    prelude::{Clock, Pubkey},
    solana_program::instruction::Instruction,
    system_program, AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
};
use litesvm::{
    types::{FailedTransactionMetadata, TransactionMetadata},
    LiteSVM,
};
use mpl_core::{
    accounts::BaseAssetV1,
    instructions::{
        AddPluginV1Builder, BurnV1Builder, CreateCollectionV2Builder, CreateV2Builder,
        TransferV1Builder, UpdatePluginV1Builder,
    },
    types::{
        Attribute, Attributes, BurnDelegate, FreezeDelegate, Key as CoreKey, PermanentBurnDelegate,
        PermanentTransferDelegate, Plugin, PluginAuthority, PluginAuthorityPair, TransferDelegate,
    },
};
use snatchers::state::{Config, CONFIG_SEED};
use snatchers_market::{
    accounts,
    errors::MarketError,
    instruction,
    state::{Listing, LISTING_SEED},
    ID,
};
use solana_account::Account;
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

type TxResult = std::result::Result<TransactionMetadata, Box<FailedTransactionMetadata>>;

const SOL: u64 = 1_000_000_000;
const SIG_FEE: u64 = 5_000;

struct MarketEnv {
    svm: LiteSVM,
    authority: Keypair,
    collection: Pubkey,
    config: Pubkey,
}

impl MarketEnv {
    fn new() -> Self {
        Self::with_collection_plugins(None)
    }

    fn with_collection_plugins(plugins: Option<Vec<PluginAuthorityPair>>) -> Self {
        let mut svm = LiteSVM::new().with_transaction_history(0);
        load_market_program(&mut svm);
        load_mpl_core_program(&mut svm);

        let authority = Keypair::new();
        svm.airdrop(&authority.pubkey(), 10 * SOL).unwrap();

        let collection =
            create_collection_with(&mut svm, &authority, "Snatchers Creatures", plugins);
        let config = config_pda();
        write_config_account(
            &mut svm,
            config,
            snatchers::ID,
            authority.pubkey(),
            collection,
        );

        Self {
            svm,
            authority,
            collection,
            config,
        }
    }

    fn funded_wallet(&mut self, lamports: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), lamports).unwrap();
        kp
    }

    fn create_other_collection(&mut self) -> Pubkey {
        create_collection_with(&mut self.svm, &self.authority, "Foreign Collection", None)
    }

    fn mint_asset(&mut self, owner: Pubkey, collection: Option<Pubkey>) -> Pubkey {
        self.mint_asset_with_plugins(owner, collection, None)
    }

    fn mint_asset_with_plugins(
        &mut self,
        owner: Pubkey,
        collection: Option<Pubkey>,
        plugins: Option<Vec<PluginAuthorityPair>>,
    ) -> Pubkey {
        let asset = Keypair::new();
        let mut builder = CreateV2Builder::new();
        builder
            .asset(asset.pubkey())
            .payer(self.authority.pubkey())
            .owner(Some(owner))
            .system_program(system_program::ID)
            .name("Moss Gremlin #1".to_string())
            .uri("https://snatchers.example/creatures/1.json".to_string());

        if let Some(col) = collection {
            builder
                .collection(Some(col))
                .authority(Some(self.authority.pubkey()));
        } else {
            builder.update_authority(Some(self.authority.pubkey()));
        }

        if let Some(plugin_list) = plugins {
            builder.plugins(plugin_list);
        }

        let ix = builder.instruction();
        send_with_signers(
            &mut self.svm,
            &self.authority,
            &[&self.authority, &asset],
            ix,
        )
        .unwrap();
        asset.pubkey()
    }

    fn list(
        &mut self,
        seller: &Keypair,
        config: Pubkey,
        collection: Pubkey,
        asset: Pubkey,
        price_lamports: u64,
    ) -> TxResult {
        let listing = listing_pda(asset);
        let ix = build(
            accounts::List {
                seller: seller.pubkey(),
                config,
                collection,
                asset,
                listing,
                mpl_core_program: mpl_core::ID,
                system_program: system_program::ID,
            },
            instruction::List { price_lamports },
        );
        send(&mut self.svm, seller, ix)
    }

    fn buy(
        &mut self,
        buyer: &Keypair,
        seller: Pubkey,
        collection: Pubkey,
        asset: Pubkey,
        expected_price_lamports: u64,
    ) -> TxResult {
        let listing = listing_pda(asset);
        let ix = build(
            accounts::BuyListing {
                buyer: buyer.pubkey(),
                seller,
                collection,
                asset,
                listing,
                mpl_core_program: mpl_core::ID,
                system_program: system_program::ID,
            },
            instruction::BuyListing {
                expected_price_lamports,
            },
        );
        send(&mut self.svm, buyer, ix)
    }

    fn cancel(&mut self, seller: &Keypair, collection: Pubkey, asset: Pubkey) -> TxResult {
        let listing = listing_pda(asset);
        let ix = build(
            accounts::CancelListing {
                seller: seller.pubkey(),
                collection,
                asset,
                listing,
                mpl_core_program: mpl_core::ID,
                system_program: system_program::ID,
            },
            instruction::CancelListing {},
        );
        send(&mut self.svm, seller, ix)
    }

    fn read_asset(&self, asset: Pubkey) -> BaseAssetV1 {
        let account = self.svm.get_account(&asset).expect("asset account missing");
        BaseAssetV1::from_bytes(&account.data).expect("valid BaseAssetV1")
    }

    fn read_listing(&self, asset: Pubkey) -> Listing {
        let listing = listing_pda(asset);
        let account = self
            .svm
            .get_account(&listing)
            .expect("listing account missing");
        Listing::try_deserialize(&mut account.data.as_slice()).expect("valid Listing")
    }

    fn set_unix_timestamp(&mut self, ts: i64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = ts;
        self.svm.set_sysvar(&clock);
    }
}

fn load_market_program(svm: &mut LiteSVM) {
    let artifact =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/snatchers_market.so");
    svm.add_program_from_file(ID, artifact)
        .expect("build the snatchers-market program with pnpm build:program first");
}

fn load_mpl_core_program(svm: &mut LiteSVM) {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mpl_core.so");
    svm.add_program_from_file(mpl_core::ID, fixture)
        .expect("mpl_core.so fixture missing");
}

fn create_collection_with(
    svm: &mut LiteSVM,
    authority: &Keypair,
    name: &str,
    plugins: Option<Vec<PluginAuthorityPair>>,
) -> Pubkey {
    let collection = Keypair::new();
    let mut builder = CreateCollectionV2Builder::new();
    builder
        .collection(collection.pubkey())
        .update_authority(Some(authority.pubkey()))
        .payer(authority.pubkey())
        .system_program(system_program::ID)
        .name(name.to_string())
        .uri("https://snatchers.example/collection.json".to_string());
    if let Some(plugin_list) = plugins {
        builder.plugins(plugin_list);
    }
    let ix = builder.instruction();
    send_with_signers(svm, authority, &[authority, &collection], ix).unwrap();
    collection.pubkey()
}

fn write_config_account(
    svm: &mut LiteSVM,
    address: Pubkey,
    owner: Pubkey,
    admin: Pubkey,
    core_collection: Pubkey,
) {
    let config = Config {
        admin,
        treasury: admin,
        core_collection,
        next_room_id: 0,
        next_creature_id: 0,
    };
    let mut data = Vec::new();
    config.try_serialize(&mut data).unwrap();
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        address,
        Account {
            lamports,
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[CONFIG_SEED], &snatchers::ID).0
}

fn listing_pda(asset: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[LISTING_SEED, asset.as_ref()], &ID).0
}

fn build(accounts: impl ToAccountMetas, instruction: impl InstructionData) -> Instruction {
    Instruction {
        program_id: ID,
        accounts: accounts.to_account_metas(None),
        data: instruction.data(),
    }
}

fn send(svm: &mut LiteSVM, signer: &Keypair, ix: Instruction) -> TxResult {
    send_with_signers(svm, signer, &[signer], ix)
}

fn send_with_signers(
    svm: &mut LiteSVM,
    payer: &Keypair,
    signers: &[&Keypair],
    ix: Instruction,
) -> TxResult {
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&payer.pubkey()),
        signers,
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx).map_err(Box::new)
}

fn assert_custom_error(result: TxResult, code: u32) {
    let failure = result.expect_err("expected transaction failure");
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(0, InstructionError::Custom(code)),
        "unexpected error; logs: {:?}",
        failure.meta.logs
    );
}

fn assert_market_error(result: TxResult, expected: MarketError) {
    assert_custom_error(result, expected.into());
}

fn assert_anchor_error(result: TxResult, expected: ErrorCode) {
    assert_custom_error(result, expected.into());
}

#[test]
fn list_and_buy_transfers_asset_and_exact_price_to_seller() {
    let mut env = MarketEnv::new();
    env.set_unix_timestamp(1_750_000_000);

    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(5 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));
    let price = 1_250_000_000; // 1.25 SOL

    let seller_before_list = env.svm.get_balance(&seller.pubkey()).unwrap();
    env.list(&seller, env.config, env.collection, asset, price)
        .unwrap();

    let listing_key = listing_pda(asset);
    let listing_rent = env.svm.get_balance(&listing_key).unwrap();
    assert!(listing_rent > 0);

    let listing = env.read_listing(asset);
    assert_eq!(listing.seller, seller.pubkey());
    assert_eq!(listing.asset, asset);
    assert_eq!(listing.price_lamports, price);
    assert_eq!(listing.created_at, 1_750_000_000);
    assert_eq!(env.read_asset(asset).owner, listing_key);

    let seller_after_list = env.svm.get_balance(&seller.pubkey()).unwrap();
    let buyer_before_buy = env.svm.get_balance(&buyer.pubkey()).unwrap();

    env.buy(&buyer, seller.pubkey(), env.collection, asset, price)
        .unwrap();

    // Asset belongs to buyer and listing PDA is closed.
    assert_eq!(env.read_asset(asset).owner, buyer.pubkey());
    assert!(env
        .svm
        .get_account(&listing_key)
        .is_none_or(|acc| acc.lamports == 0 && acc.data.is_empty()));

    // Seller receives exact price + reclaimed listing rent on buy; net across list->buy
    // (excluding seller's own list tx fee) is exactly `price`.
    let seller_after_buy = env.svm.get_balance(&seller.pubkey()).unwrap();
    let buyer_after_buy = env.svm.get_balance(&buyer.pubkey()).unwrap();
    assert_eq!(seller_after_buy - seller_after_list, price + listing_rent);
    assert_eq!(seller_after_buy + SIG_FEE - seller_before_list, price);
    assert_eq!(buyer_before_buy - buyer_after_buy, price + SIG_FEE);
}

#[test]
fn rejects_price_mismatch_after_relist() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(15 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    let price_initial = 100_000_000; // 0.1 SOL
    let price_raised = 10 * SOL;

    env.list(&seller, env.config, env.collection, asset, price_initial)
        .unwrap();
    env.cancel(&seller, env.collection, asset).unwrap();
    env.list(&seller, env.config, env.collection, asset, price_raised)
        .unwrap();

    let listing_key = listing_pda(asset);
    let listing_rent = env.svm.get_balance(&listing_key).unwrap();
    let seller_before = env.svm.get_balance(&seller.pubkey()).unwrap();
    let buyer_before = env.svm.get_balance(&buyer.pubkey()).unwrap();

    // Stale buyer tx expecting P1 fails with PriceMismatch; no sale lamports or asset move
    // (buyer only pays the base signature fee for the failed transaction).
    let res = env.buy(
        &buyer,
        seller.pubkey(),
        env.collection,
        asset,
        price_initial,
    );
    assert_market_error(res, MarketError::PriceMismatch);
    assert_eq!(
        env.svm.get_balance(&seller.pubkey()).unwrap(),
        seller_before
    );
    assert_eq!(
        buyer_before - env.svm.get_balance(&buyer.pubkey()).unwrap(),
        SIG_FEE
    );
    assert_eq!(env.read_asset(asset).owner, listing_key);

    // Buying with the current price P2 succeeds.
    env.buy(&buyer, seller.pubkey(), env.collection, asset, price_raised)
        .unwrap();
    assert_eq!(env.read_asset(asset).owner, buyer.pubkey());
    assert_eq!(
        env.svm.get_balance(&seller.pubkey()).unwrap() - seller_before,
        price_raised + listing_rent
    );
    assert_eq!(
        buyer_before - env.svm.get_balance(&buyer.pubkey()).unwrap(),
        price_raised + 2 * SIG_FEE
    );
}

#[test]
fn list_and_buy_handles_asset_with_attributes_plugin() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(3 * SOL);
    let plugins = vec![PluginAuthorityPair {
        plugin: Plugin::Attributes(Attributes {
            attribute_list: vec![
                Attribute {
                    key: "species".to_string(),
                    value: "3".to_string(),
                },
                Attribute {
                    key: "rarity".to_string(),
                    value: "4".to_string(),
                },
                Attribute {
                    key: "mutation".to_string(),
                    value: "2".to_string(),
                },
            ],
        }),
        authority: Some(PluginAuthority::UpdateAuthority),
    }];
    let asset = env.mint_asset_with_plugins(seller.pubkey(), Some(env.collection), Some(plugins));
    let price = 500_000_000;

    env.list(&seller, env.config, env.collection, asset, price)
        .unwrap();
    env.buy(&buyer, seller.pubkey(), env.collection, asset, price)
        .unwrap();
    assert_eq!(env.read_asset(asset).owner, buyer.pubkey());
}

#[test]
fn cancel_returns_asset_and_rent_and_allows_relist() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    let seller_before_list = env.svm.get_balance(&seller.pubkey()).unwrap();
    env.list(&seller, env.config, env.collection, asset, 500_000_000)
        .unwrap();

    let listing_key = listing_pda(asset);
    assert_eq!(env.read_asset(asset).owner, listing_key);

    env.cancel(&seller, env.collection, asset).unwrap();
    assert_eq!(env.read_asset(asset).owner, seller.pubkey());
    assert!(env
        .svm
        .get_account(&listing_key)
        .is_none_or(|acc| acc.lamports == 0 && acc.data.is_empty()));

    let seller_after_cancel = env.svm.get_balance(&seller.pubkey()).unwrap();
    assert_eq!(seller_before_list - seller_after_cancel, 2 * SIG_FEE);

    // Re-listing the same asset succeeds after cancellation.
    env.list(&seller, env.config, env.collection, asset, 750_000_000)
        .unwrap();
    assert_eq!(env.read_listing(asset).price_lamports, 750_000_000);
}

#[test]
fn cancel_recovers_stale_listing_after_permanent_delegate_transfer() {
    let delegate = Keypair::new();
    let collection_plugins = vec![PluginAuthorityPair {
        plugin: Plugin::PermanentTransferDelegate(PermanentTransferDelegate {}),
        authority: Some(PluginAuthority::Address {
            address: delegate.pubkey(),
        }),
    }];
    let mut env = MarketEnv::with_collection_plugins(Some(collection_plugins));
    env.svm.airdrop(&delegate.pubkey(), 2 * SOL).unwrap();

    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(3 * SOL);
    let new_owner = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));
    let price = SOL;

    env.list(&seller, env.config, env.collection, asset, price)
        .unwrap();
    let listing_key = listing_pda(asset);
    let listing_rent = env.svm.get_balance(&listing_key).unwrap();
    assert_eq!(env.read_asset(asset).owner, listing_key);

    // Permanent transfer delegate moves the asset out of escrow directly to new_owner.
    let seize_ix = TransferV1Builder::new()
        .asset(asset)
        .collection(Some(env.collection))
        .payer(delegate.pubkey())
        .authority(Some(delegate.pubkey()))
        .new_owner(new_owner.pubkey())
        .system_program(Some(system_program::ID))
        .instruction();
    send(&mut env.svm, &delegate, seize_ix).unwrap();
    assert_eq!(env.read_asset(asset).owner, new_owner.pubkey());

    // Buy remains strict and rejects with no SOL moved (buyer only pays tx fee).
    let seller_before_buy = env.svm.get_balance(&seller.pubkey()).unwrap();
    let buyer_before_buy = env.svm.get_balance(&buyer.pubkey()).unwrap();
    let buy_res = env.buy(&buyer, seller.pubkey(), env.collection, asset, price);
    assert_market_error(buy_res, MarketError::AssetNotEscrowed);
    assert_eq!(
        env.svm.get_balance(&seller.pubkey()).unwrap(),
        seller_before_buy
    );
    assert_eq!(
        buyer_before_buy - env.svm.get_balance(&buyer.pubkey()).unwrap(),
        SIG_FEE
    );

    // Cancel remains seller-only even when stale.
    let unauthorized_cancel = env.cancel(&new_owner, env.collection, asset);
    assert_market_error(unauthorized_cancel, MarketError::UnauthorizedSeller);

    // Seller cancels the stale listing, closing the PDA and reclaiming rent.
    let seller_before_cancel = env.svm.get_balance(&seller.pubkey()).unwrap();
    env.cancel(&seller, env.collection, asset).unwrap();
    assert!(env
        .svm
        .get_account(&listing_key)
        .is_none_or(|acc| acc.lamports == 0 && acc.data.is_empty()));
    assert_eq!(
        env.svm.get_balance(&seller.pubkey()).unwrap() + SIG_FEE - seller_before_cancel,
        listing_rent
    );
    assert_eq!(env.read_asset(asset).owner, new_owner.pubkey());

    // Now that the stale listing PDA is closed, the new owner can list the asset.
    env.list(&new_owner, env.config, env.collection, asset, 2 * SOL)
        .unwrap();
    let new_listing = env.read_listing(asset);
    assert_eq!(new_listing.seller, new_owner.pubkey());
    assert_eq!(new_listing.price_lamports, 2 * SOL);
    assert_eq!(env.read_asset(asset).owner, listing_key);
}

#[test]
fn cancel_recovers_stale_listing_when_asset_account_closed() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(3 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, SOL)
        .unwrap();
    let listing_key = listing_pda(asset);
    let listing_rent = env.svm.get_balance(&listing_key).unwrap();

    // Simulate a burned/reclaimed asset account owned by SystemProgram with empty data.
    env.svm
        .set_account(
            asset,
            Account {
                lamports: 0,
                data: Vec::new(),
                owner: system_program::ID,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();

    let buy_res = env.buy(&buyer, seller.pubkey(), env.collection, asset, SOL);
    assert_market_error(buy_res, MarketError::InvalidAsset);

    let seller_before_cancel = env.svm.get_balance(&seller.pubkey()).unwrap();
    env.cancel(&seller, env.collection, asset).unwrap();
    assert!(env
        .svm
        .get_account(&listing_key)
        .is_none_or(|acc| acc.lamports == 0 && acc.data.is_empty()));
    assert_eq!(
        env.svm.get_balance(&seller.pubkey()).unwrap() + SIG_FEE - seller_before_cancel,
        listing_rent
    );
}

#[test]
fn cancel_recovers_deposit_when_core_burned_the_asset() {
    let delegate = Keypair::new();
    let mut env = MarketEnv::with_collection_plugins(Some(vec![PluginAuthorityPair {
        plugin: Plugin::PermanentBurnDelegate(PermanentBurnDelegate {}),
        authority: Some(PluginAuthority::Address {
            address: delegate.pubkey(),
        }),
    }]));
    env.svm.airdrop(&delegate.pubkey(), 2 * SOL).unwrap();
    let seller = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, SOL)
        .unwrap();
    let listing_key = listing_pda(asset);
    let listing_rent = env.svm.get_balance(&listing_key).unwrap();

    let burn_ix = BurnV1Builder::new()
        .asset(asset)
        .collection(Some(env.collection))
        .payer(delegate.pubkey())
        .authority(Some(delegate.pubkey()))
        .system_program(Some(system_program::ID))
        .instruction();
    send(&mut env.svm, &delegate, burn_ix).unwrap();

    // Core keeps a burned asset's account, so ownership alone doesn't tell that it is gone.
    let burned = env.svm.get_account(&asset).unwrap();
    assert_eq!(burned.owner, mpl_core::ID);
    assert_eq!(burned.data, [CoreKey::Uninitialized as u8]);

    let seller_before_cancel = env.svm.get_balance(&seller.pubkey()).unwrap();
    env.cancel(&seller, env.collection, asset).unwrap();
    assert!(env
        .svm
        .get_account(&listing_key)
        .is_none_or(|acc| acc.lamports == 0 && acc.data.is_empty()));
    assert_eq!(
        env.svm.get_balance(&seller.pubkey()).unwrap() + SIG_FEE - seller_before_cancel,
        listing_rent
    );
}

#[test]
fn cancel_keeps_the_listing_when_the_asset_cannot_be_decoded() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, SOL)
        .unwrap();
    let listing_key = listing_pda(asset);
    let listing_before = env.svm.get_account(&listing_key).unwrap();
    let escrowed = env.svm.get_account(&asset).unwrap();

    let with_key = |key: u8| {
        let mut data = escrowed.data.clone();
        data[0] = key;
        data
    };
    let unreadable = [
        ("a key this build doesn't know", with_key(u8::MAX)),
        (
            "another kind of asset",
            with_key(CoreKey::HashedAssetV1 as u8),
        ),
        ("cleared key, data still there", with_key(0)),
        ("cut off after the key", vec![CoreKey::AssetV1 as u8]),
        ("no data", Vec::new()),
    ];
    for (case, data) in unreadable {
        let account = Account {
            data,
            ..escrowed.clone()
        };
        env.svm.set_account(asset, account.clone()).unwrap();
        env.svm.expire_blockhash();

        let res = env.cancel(&seller, env.collection, asset);
        assert_market_error(res, MarketError::InvalidAsset);
        assert_eq!(
            env.svm.get_account(&listing_key).unwrap(),
            listing_before,
            "{case}"
        );
        assert_eq!(env.svm.get_account(&asset).unwrap(), account, "{case}");
    }

    // The seller gets the asset back once the program can read it again.
    env.svm.set_account(asset, escrowed).unwrap();
    env.svm.expire_blockhash();
    env.cancel(&seller, env.collection, asset).unwrap();
    assert_eq!(env.read_asset(asset).owner, seller.pubkey());
}

#[test]
fn rejects_buyer_equal_to_seller() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(3 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, 500_000_000)
        .unwrap();

    let res = env.buy(&seller, seller.pubkey(), env.collection, asset, 500_000_000);
    assert_market_error(res, MarketError::BuyerIsSeller);
    assert_eq!(env.read_asset(asset).owner, listing_pda(asset));
}

#[test]
fn rejects_non_seller_cancel() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let intruder = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, 500_000_000)
        .unwrap();

    let res = env.cancel(&intruder, env.collection, asset);
    assert_market_error(res, MarketError::UnauthorizedSeller);
    assert_eq!(env.read_asset(asset).owner, listing_pda(asset));
}

#[test]
fn rejects_asset_outside_snatchers_collection() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);

    // Case 1: asset belonging to a different Core collection.
    let other_collection = env.create_other_collection();
    let foreign_asset = env.mint_asset(seller.pubkey(), Some(other_collection));

    let res_wrong_col_arg = env.list(&seller, env.config, other_collection, foreign_asset, SOL);
    assert_market_error(res_wrong_col_arg, MarketError::InvalidCollection);

    let res_snatchers_col_arg = env.list(&seller, env.config, env.collection, foreign_asset, SOL);
    assert_market_error(res_snatchers_col_arg, MarketError::AssetNotInCollection);

    // Case 2: standalone asset with no collection.
    let uncollected_asset = env.mint_asset(seller.pubkey(), None);
    let res_uncollected = env.list(&seller, env.config, env.collection, uncollected_asset, SOL);
    assert_market_error(res_uncollected, MarketError::AssetNotInCollection);
}

#[test]
fn rejects_wrong_or_foreign_config() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let foreign_collection = env.create_other_collection();
    let foreign_asset = env.mint_asset(seller.pubkey(), Some(foreign_collection));

    // Fake Config owned by a foreign program at a non-PDA address.
    let fake_program = Pubkey::new_unique();
    let fake_config_addr = Pubkey::new_unique();
    write_config_account(
        &mut env.svm,
        fake_config_addr,
        fake_program,
        env.authority.pubkey(),
        foreign_collection,
    );
    let res_foreign_owner = env.list(
        &seller,
        fake_config_addr,
        foreign_collection,
        foreign_asset,
        SOL,
    );
    assert_anchor_error(res_foreign_owner, ErrorCode::AccountOwnedByWrongProgram);

    // Fake Config owned by snatchers::ID but at a wrong (non-["config"]) address.
    let wrong_addr_config = Pubkey::new_unique();
    write_config_account(
        &mut env.svm,
        wrong_addr_config,
        snatchers::ID,
        env.authority.pubkey(),
        foreign_collection,
    );
    let res_wrong_pda = env.list(
        &seller,
        wrong_addr_config,
        foreign_collection,
        foreign_asset,
        SOL,
    );
    assert_anchor_error(res_wrong_pda, ErrorCode::ConstraintSeeds);

    // Real config PDA address overwritten to be owned by a foreign program.
    write_config_account(
        &mut env.svm,
        env.config,
        fake_program,
        env.authority.pubkey(),
        foreign_collection,
    );
    let res_hijacked_owner = env.list(&seller, env.config, foreign_collection, foreign_asset, SOL);
    assert_anchor_error(res_hijacked_owner, ErrorCode::AccountOwnedByWrongProgram);
}

#[test]
fn rejects_double_list() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, SOL)
        .unwrap();

    // Listing the same asset a second time fails inside Anchor 1.2.2's `init` CPI because
    // the listing PDA already holds lamports (CreateAccountAllowPrefund -> InvalidInstructionData).
    let res = env.list(&seller, env.config, env.collection, asset, 2 * SOL);
    let failure = res.expect_err("double list must fail");
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(0, InstructionError::InvalidInstructionData),
        "unexpected error; logs: {:?}",
        failure.meta.logs
    );
    assert_eq!(env.read_listing(asset).price_lamports, SOL);
}

#[test]
fn rejects_buy_of_cancelled_listing() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(3 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    env.list(&seller, env.config, env.collection, asset, SOL)
        .unwrap();
    env.cancel(&seller, env.collection, asset).unwrap();

    let res = env.buy(&buyer, seller.pubkey(), env.collection, asset, SOL);
    assert_anchor_error(res, ErrorCode::AccountNotInitialized);
    assert_eq!(env.read_asset(asset).owner, seller.pubkey());
}

#[test]
fn rejects_zero_price_and_non_owner_list() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let thief = env.funded_wallet(2 * SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));

    let res_zero = env.list(&seller, env.config, env.collection, asset, 0);
    assert_market_error(res_zero, MarketError::InvalidPrice);

    let res_not_owner = env.list(&thief, env.config, env.collection, asset, SOL);
    assert_market_error(res_not_owner, MarketError::NotAssetOwner);
}

/// An owner can give a stranger the right to move, burn or freeze an asset. Metaplex Core drops
/// those rights when the owner changes, so they can't reach into the escrow or the buyer's wallet.
#[test]
fn delegates_added_before_listing_lose_their_power_in_escrow_and_after_the_sale() {
    let mut env = MarketEnv::new();
    let seller = env.funded_wallet(2 * SOL);
    let buyer = env.funded_wallet(3 * SOL);
    let accomplice = env.funded_wallet(SOL);
    let asset = env.mint_asset(seller.pubkey(), Some(env.collection));
    let authority = PluginAuthority::Address {
        address: accomplice.pubkey(),
    };
    for plugin in [
        Plugin::TransferDelegate(TransferDelegate {}),
        Plugin::BurnDelegate(BurnDelegate {}),
        Plugin::FreezeDelegate(FreezeDelegate { frozen: false }),
    ] {
        let ix = AddPluginV1Builder::new()
            .asset(asset)
            .collection(Some(env.collection))
            .payer(seller.pubkey())
            .system_program(system_program::ID)
            .plugin(plugin)
            .init_authority(authority.clone())
            .instruction();
        send(&mut env.svm, &seller, ix).unwrap();
    }
    let collection = env.collection;
    let attacks = [
        TransferV1Builder::new()
            .asset(asset)
            .collection(Some(collection))
            .payer(accomplice.pubkey())
            .new_owner(accomplice.pubkey())
            .system_program(Some(system_program::ID))
            .instruction(),
        BurnV1Builder::new()
            .asset(asset)
            .collection(Some(collection))
            .payer(accomplice.pubkey())
            .system_program(Some(system_program::ID))
            .instruction(),
        UpdatePluginV1Builder::new()
            .asset(asset)
            .collection(Some(collection))
            .payer(accomplice.pubkey())
            .system_program(system_program::ID)
            .plugin(Plugin::FreezeDelegate(FreezeDelegate { frozen: true }))
            .instruction(),
    ];

    // Every right works while the seller still owns the asset.
    for ix in &attacks {
        let mut svm = env.svm.clone();
        send(&mut svm, &accomplice, ix.clone()).unwrap();
    }

    env.list(&seller, env.config, collection, asset, SOL)
        .unwrap();
    for ix in &attacks {
        assert!(send(&mut env.svm, &accomplice, ix.clone()).is_err());
    }
    assert_eq!(env.read_asset(asset).owner, listing_pda(asset));

    env.buy(&buyer, seller.pubkey(), collection, asset, SOL)
        .unwrap();
    env.svm.expire_blockhash();
    for ix in &attacks {
        assert!(send(&mut env.svm, &accomplice, ix.clone()).is_err());
    }
    assert_eq!(env.read_asset(asset).owner, buyer.pubkey());
}
