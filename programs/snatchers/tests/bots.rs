use std::path::Path;

use anchor_lang::{
    error::ErrorCode as AnchorErrorCode,
    prelude::Pubkey,
    solana_program::{
        bpf_loader_upgradeable::{self, UpgradeableLoaderState},
        instruction::Instruction,
    },
    system_program, AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
};
use litesvm::{types::FailedTransactionMetadata, LiteSVM};
use snatchers::{
    accounts, constants as game,
    errors::SnatchersError,
    instruction,
    state::{
        Base, BotAuthority, Config, PlayerState, Room, RoomState, BASE_SEED, BOT_AUTHORITY_SEED,
        CONFIG_SEED, PLAYER_SEED, ROOM_SEED,
    },
    ID,
};
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

type TxResult = std::result::Result<(), Box<FailedTransactionMetadata>>;

struct BotHarness {
    svm: LiteSVM,
    admin: Keypair,
    config: Pubkey,
}

impl BotHarness {
    fn new() -> Self {
        let mut svm = LiteSVM::new().with_transaction_history(0);
        let artifact =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/snatchers.so");
        svm.add_program_from_file(ID, artifact)
            .expect("build the Snatchers program with pnpm build:program first");

        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 1_000_000_000).unwrap();

        let program_data =
            Pubkey::find_program_address(&[ID.as_ref()], &bpf_loader_upgradeable::ID).0;
        let mut account = svm.get_account(&program_data).unwrap();
        let metadata = bincode::serialize(&UpgradeableLoaderState::ProgramData {
            slot: 0,
            upgrade_authority_address: Some(admin.pubkey()),
        })
        .unwrap();
        account.data[..metadata.len()].copy_from_slice(&metadata);
        svm.set_account(program_data, account).unwrap();

        let config = pda(&[CONFIG_SEED]);
        let ix = build(
            accounts::InitConfig {
                admin: admin.pubkey(),
                program_data,
                config,
                system_program: system_program::ID,
            },
            instruction::InitConfig {
                treasury: admin.pubkey(),
                core_collection: Pubkey::new_unique(),
            },
        );
        send(&mut svm, &admin, ix).unwrap();

        Self { svm, admin, config }
    }

    fn funded_key(&mut self) -> Keypair {
        let keypair = Keypair::new();
        self.svm.airdrop(&keypair.pubkey(), 50_000_000).unwrap();
        keypair
    }

    fn create_room(&mut self, max_players: u8, fill_with_bots: bool) -> Pubkey {
        let id = self.read::<Config>(self.config).next_room_id;
        let room = pda(&[ROOM_SEED, &id.to_le_bytes()]);
        let ix = build(
            accounts::CreateRoom {
                creator: self.admin.pubkey(),
                config: self.config,
                room,
                system_program: system_program::ID,
            },
            instruction::CreateRoom {
                max_players,
                fill_with_bots,
                ms_per_slot: 50,
            },
        );
        send(&mut self.svm, &self.admin, ix).unwrap();
        room
    }

    fn add_bot_authority_as(&mut self, signer: &Keypair, authority: Pubkey) -> TxResult {
        let ix = build(
            accounts::AddBotAuthority {
                admin: signer.pubkey(),
                config: self.config,
                bot_authority: bot_authority_pda(authority),
                system_program: system_program::ID,
            },
            instruction::AddBotAuthority { authority },
        );
        send(&mut self.svm, signer, ix)
    }

    fn add_bot_authority(&mut self, authority: Pubkey) -> TxResult {
        let ix = build(
            accounts::AddBotAuthority {
                admin: self.admin.pubkey(),
                config: self.config,
                bot_authority: bot_authority_pda(authority),
                system_program: system_program::ID,
            },
            instruction::AddBotAuthority { authority },
        );
        send(&mut self.svm, &self.admin, ix)
    }

    fn remove_bot_authority_as(&mut self, signer: &Keypair, authority: Pubkey) -> TxResult {
        let ix = build(
            accounts::RemoveBotAuthority {
                admin: signer.pubkey(),
                config: self.config,
                bot_authority: bot_authority_pda(authority),
            },
            instruction::RemoveBotAuthority {},
        );
        send(&mut self.svm, signer, ix)
    }

    fn remove_bot_authority(&mut self, authority: Pubkey) -> TxResult {
        let ix = build(
            accounts::RemoveBotAuthority {
                admin: self.admin.pubkey(),
                config: self.config,
                bot_authority: bot_authority_pda(authority),
            },
            instruction::RemoveBotAuthority {},
        );
        send(&mut self.svm, &self.admin, ix)
    }

    fn assign_bot_with_pda(
        &mut self,
        room: Pubkey,
        bot: &Keypair,
        bot_authority: Pubkey,
        base_idx: u8,
    ) -> TxResult {
        let ix = build(
            accounts::AssignBot {
                authority: bot.pubkey(),
                bot_authority,
                room,
                player: player_pda(room, bot.pubkey()),
                base: base_pda(room, base_idx),
                system_program: system_program::ID,
            },
            instruction::AssignBot { base_idx },
        );
        send(&mut self.svm, bot, ix)
    }

    fn assign_bot(&mut self, room: Pubkey, bot: &Keypair, base_idx: u8) -> TxResult {
        self.assign_bot_with_pda(room, bot, bot_authority_pda(bot.pubkey()), base_idx)
    }

    fn join_room(&mut self, room: Pubkey, player: &Keypair, base_idx: u8) -> TxResult {
        let ix = build(
            accounts::JoinRoom {
                authority: player.pubkey(),
                room,
                player: player_pda(room, player.pubkey()),
                base: base_pda(room, base_idx),
                system_program: system_program::ID,
            },
            instruction::JoinRoom { base_idx },
        );
        send(&mut self.svm, player, ix)
    }

    fn read<T: AccountDeserialize>(&self, key: Pubkey) -> T {
        T::try_deserialize(&mut self.svm.get_account(&key).unwrap().data.as_slice()).unwrap()
    }

    fn write<T: AccountSerialize>(&mut self, key: Pubkey, state: &T) {
        let mut account = self.svm.get_account(&key).unwrap();
        let mut data = Vec::new();
        state.try_serialize(&mut data).unwrap();
        account.data.fill(0);
        account.data[..data.len()].copy_from_slice(&data);
        self.svm.set_account(key, account).unwrap();
    }
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &ID).0
}

fn bot_authority_pda(authority: Pubkey) -> Pubkey {
    pda(&[BOT_AUTHORITY_SEED, authority.as_ref()])
}

fn player_pda(room: Pubkey, authority: Pubkey) -> Pubkey {
    pda(&[PLAYER_SEED, room.as_ref(), authority.as_ref()])
}

fn base_pda(room: Pubkey, index: u8) -> Pubkey {
    pda(&[BASE_SEED, room.as_ref(), &[index]])
}

fn build(accounts: impl ToAccountMetas, instruction: impl InstructionData) -> Instruction {
    Instruction {
        program_id: ID,
        accounts: accounts.to_account_metas(None),
        data: instruction.data(),
    }
}

fn send(svm: &mut LiteSVM, signer: &Keypair, ix: Instruction) -> TxResult {
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&signer.pubkey()),
        &[signer],
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx).map(|_| ()).map_err(Box::new)
}

fn rejects_custom(result: TxResult, code: u32) {
    let failure = result.unwrap_err();
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(0, InstructionError::Custom(code)),
        "{:?}",
        failure.meta.logs
    );
}

fn rejects(result: TxResult, error: SnatchersError) {
    rejects_custom(result, error.into());
}

fn rejects_anchor(result: TxResult, error: AnchorErrorCode) {
    rejects_custom(result, error.into());
}

#[test]
fn whitelisted_bot_takes_seat_and_human_can_join_free_seat() {
    let mut game = BotHarness::new();
    let room = game.create_room(game::MAX_PLAYERS, true);
    let bot = game.funded_key();
    let human = game.funded_key();

    game.add_bot_authority(bot.pubkey()).unwrap();
    let record = game.read::<BotAuthority>(bot_authority_pda(bot.pubkey()));
    let (_, expected_bump) =
        Pubkey::find_program_address(&[BOT_AUTHORITY_SEED, bot.pubkey().as_ref()], &ID);
    assert_eq!(record.authority, bot.pubkey());
    assert_eq!(record.added_by, game.admin.pubkey());
    assert_eq!(record.bump, expected_bump);

    game.assign_bot(room, &bot, 2).unwrap();
    let bot_state = game.read::<PlayerState>(player_pda(room, bot.pubkey()));
    let spawn = game::BASES[2].spawn;
    assert_eq!(bot_state.room, room);
    assert_eq!(bot_state.authority, bot.pubkey());
    assert_eq!(bot_state.base_idx, 2);
    assert_eq!((bot_state.x, bot_state.y), (spawn.x, spawn.y));
    assert_eq!(bot_state.cash, game::STARTING_CASH_MILLI);
    assert!(bot_state.is_bot);
    let bot_base = game.read::<Base>(base_pda(room, 2));
    assert_eq!(bot_base.room, room);
    assert_eq!(bot_base.owner, bot.pubkey());

    game.join_room(room, &human, 0).unwrap();
    let human_state = game.read::<PlayerState>(player_pda(room, human.pubkey()));
    assert!(!human_state.is_bot);
    assert_eq!(human_state.base_idx, 0);

    let room_state = game.read::<Room>(room);
    assert_eq!(room_state.players[0], human.pubkey());
    assert_eq!(room_state.players[2], bot.pubkey());
}

#[test]
fn non_whitelisted_key_and_spoofed_pda_are_rejected() {
    let mut game = BotHarness::new();
    let room = game.create_room(game::MAX_PLAYERS, true);
    let rogue = game.funded_key();
    let real_bot = game.funded_key();
    game.add_bot_authority(real_bot.pubkey()).unwrap();

    rejects_anchor(
        game.assign_bot(room, &rogue, 0),
        AnchorErrorCode::AccountNotInitialized,
    );
    rejects_anchor(
        game.assign_bot_with_pda(room, &rogue, bot_authority_pda(real_bot.pubkey()), 0),
        AnchorErrorCode::ConstraintSeeds,
    );
    assert!(game
        .svm
        .get_account(&player_pda(room, rogue.pubkey()))
        .is_none());
    assert_eq!(game.read::<Room>(room).players[0], Pubkey::default());
}

#[test]
fn assign_bot_rejects_room_with_bots_disabled() {
    let mut game = BotHarness::new();
    let room = game.create_room(game::MAX_PLAYERS, false);
    let bot = game.funded_key();
    let human = game.funded_key();
    game.add_bot_authority(bot.pubkey()).unwrap();

    rejects(game.assign_bot(room, &bot, 0), SnatchersError::BotsDisabled);
    assert!(game
        .svm
        .get_account(&player_pda(room, bot.pubkey()))
        .is_none());

    // Humans can still join a normal room as usual.
    game.join_room(room, &human, 0).unwrap();
    assert!(
        !game
            .read::<PlayerState>(player_pda(room, human.pubkey()))
            .is_bot
    );
}

#[test]
fn admin_only_whitelist_and_removal_blocks_future_assign() {
    let mut game = BotHarness::new();
    let room = game.create_room(game::MAX_PLAYERS, true);
    let outsider = game.funded_key();
    let bot = game.funded_key();

    rejects(
        game.add_bot_authority_as(&outsider, bot.pubkey()),
        SnatchersError::NotOwner,
    );
    rejects(
        game.add_bot_authority(Pubkey::default()),
        SnatchersError::InvalidBotAuthority,
    );

    game.add_bot_authority(bot.pubkey()).unwrap();
    assert!(game.add_bot_authority(bot.pubkey()).is_err());
    rejects(
        game.remove_bot_authority_as(&outsider, bot.pubkey()),
        SnatchersError::NotOwner,
    );

    let pda_key = bot_authority_pda(bot.pubkey());
    let pda_lamports = game.svm.get_account(&pda_key).unwrap().lamports;
    let admin_before = game.svm.get_account(&game.admin.pubkey()).unwrap().lamports;

    game.remove_bot_authority(bot.pubkey()).unwrap();

    assert!(game
        .svm
        .get_account(&pda_key)
        .is_none_or(|acc| acc.lamports == 0 && acc.data.is_empty()));
    let admin_after = game.svm.get_account(&game.admin.pubkey()).unwrap().lamports;
    assert!(admin_after > admin_before);
    assert!(admin_after <= admin_before + pda_lamports);

    rejects_anchor(
        game.assign_bot(room, &bot, 0),
        AnchorErrorCode::AccountNotInitialized,
    );

    // Re-adding a removed bot authority works cleanly.
    game.add_bot_authority(bot.pubkey()).unwrap();
    game.assign_bot(room, &bot, 0).unwrap();
    assert!(
        game.read::<PlayerState>(player_pda(room, bot.pubkey()))
            .is_bot
    );
}

#[test]
fn assign_bot_enforces_room_seat_capacity_and_lobby_rules() {
    let mut game = BotHarness::new();
    let room = game.create_room(game::MIN_PLAYERS, true);
    let human = game.funded_key();
    let mut bots: Vec<Keypair> = (0..game::MIN_PLAYERS)
        .map(|_| {
            let bot = game.funded_key();
            game.add_bot_authority(bot.pubkey()).unwrap();
            bot
        })
        .collect();
    let extra_bot = bots.pop().unwrap();

    game.join_room(room, &human, 0).unwrap();

    // Occupied seat (taken by human) and out-of-range base rejected.
    rejects(
        game.assign_bot(room, &bots[0], 0),
        SnatchersError::BaseOccupied,
    );
    rejects(
        game.assign_bot(room, &bots[0], game::MAX_PLAYERS),
        SnatchersError::InvalidBase,
    );

    // Bots fill all remaining seats up to room capacity.
    for (idx, bot) in bots.iter().enumerate() {
        game.assign_bot(room, bot, (idx + 1) as u8).unwrap();
    }

    // Extra bot when room is full is rejected.
    rejects(
        game.assign_bot(room, &extra_bot, game::MIN_PLAYERS),
        SnatchersError::RoomFull,
    );

    // In a larger room, the same bot cannot join twice, and occupied bot seat rejects others.
    let large_room = game.create_room(game::MAX_PLAYERS, true);
    game.assign_bot(large_room, &bots[0], 3).unwrap();
    rejects(
        game.assign_bot(large_room, &bots[0], 4),
        SnatchersError::AlreadyJoined,
    );
    rejects(
        game.assign_bot(large_room, &extra_bot, 3),
        SnatchersError::BaseOccupied,
    );
    rejects(
        game.join_room(large_room, &human, 3),
        SnatchersError::BaseOccupied,
    );

    // Sealed roster rejects bots.
    let mut state = game.read::<Room>(large_room);
    state.validator = Pubkey::new_unique();
    game.write(large_room, &state);
    rejects(
        game.assign_bot(large_room, &extra_bot, 4),
        SnatchersError::NotInLobby,
    );

    // Running room rejects bots.
    state.validator = Pubkey::default();
    state.state = RoomState::Running;
    game.write(large_room, &state);
    rejects(
        game.assign_bot(large_room, &extra_bot, 4),
        SnatchersError::NotInLobby,
    );
}
