use std::path::Path;

use anchor_lang::{
    error::ErrorCode,
    prelude::{pubkey, Clock, Pubkey},
    solana_program::{
        bpf_loader_upgradeable::{self, UpgradeableLoaderState},
        instruction::{AccountMeta, Instruction},
    },
    system_program, AccountDeserialize, AccountSerialize, AnchorDeserialize, Discriminator,
    InstructionData, ToAccountMetas,
};
use base64::{prelude::BASE64_STANDARD, Engine};
use ephemeral_rollups_sdk::{
    consts::{DELEGATION_PROGRAM_ID, MAGIC_ACCOUNT_VAULT_ID, MAGIC_CONTEXT_ID, MAGIC_PROGRAM_ID},
    vrf::consts::scoped_vrf_identity_const,
};
use litesvm::{types::FailedTransactionMetadata, LiteSVM};
use mpl_core::{accounts::BaseCollectionV1, types::UpdateAuthority, Asset};
use session_keys::SessionTokenV2;
use snatchers::{
    accounts, constants as game,
    errors::SnatchersError,
    instruction,
    instructions::{
        cash_out::{COLLECTION_AUTHORITY_SEED, COLLECTION_SEED, CREATURE_ASSET_SEED},
        deposit::{CreatureStolen, MAX_SPONSORED_COMMITS},
    },
    state::{
        Base, BeltItem, Carried, CarryKind, Config, CreatureRec, PlayerState, Room, RoomState,
        BASE_SEED, CONFIG_SEED, PLAYER_SEED, ROOM_SEED,
    },
    ID,
};
use solana_instruction_error::InstructionError;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

#[path = "program/cheats.rs"]
mod cheats;
#[path = "program/steal.rs"]
mod steal;

const DEVNET_EU: Pubkey = pubkey!("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e");

type TxResult = std::result::Result<(), Box<FailedTransactionMetadata>>;
type Seat = (u8, Pubkey, Pubkey);

struct Game {
    svm: LiteSVM,
    admin: Keypair,
    config: Pubkey,
}

impl Game {
    fn new() -> Self {
        let mut svm = LiteSVM::new().with_transaction_history(0);
        load_program(&mut svm, ID);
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

    fn create(&mut self, max_players: u8, ms_per_slot: u16) -> (Pubkey, TxResult) {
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
                fill_with_bots: true,
                ms_per_slot,
            },
        );
        (room, send(&mut self.svm, &self.admin, ix))
    }

    fn funded_player(&mut self) -> Keypair {
        let player = Keypair::new();
        self.svm.airdrop(&player.pubkey(), 20_000_000).unwrap();
        player
    }

    fn join(&mut self, room: Pubkey, authority: &Keypair, base_idx: u8) -> TxResult {
        let player = player_pda(room, authority.pubkey());
        let base = base_pda(room, base_idx);
        let ix = build(
            accounts::JoinRoom {
                authority: authority.pubkey(),
                room,
                player,
                base,
                system_program: system_program::ID,
            },
            instruction::JoinRoom { base_idx },
        );
        send(&mut self.svm, authority, ix)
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

fn load_program(svm: &mut LiteSVM, address: Pubkey) {
    // SNATCHERS_SO lets parallel worktrees that share one target dir test their own build.
    let artifact = std::env::var_os("SNATCHERS_SO")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/snatchers.so")
        });
    svm.add_program_from_file(address, artifact)
        .expect("build the Snatchers program with pnpm build:program first");
}

/// Accepts every CPI, standing in for a Magic program that schedules the commit.
fn load_noop_program(svm: &mut LiteSVM, address: Pubkey) {
    svm.add_program(address, include_bytes!("fixtures/noop.so"))
        .unwrap();
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &ID).0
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
    send_measured(svm, signer, ix).map(|_| ())
}

fn send_measured(
    svm: &mut LiteSVM,
    signer: &Keypair,
    ix: Instruction,
) -> std::result::Result<u64, Box<FailedTransactionMetadata>> {
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&signer.pubkey()),
        &[signer],
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx)
        .map(|meta| meta.compute_units_consumed)
        .map_err(Box::new)
}

fn rejects(result: TxResult, error: SnatchersError) {
    let failure = result.unwrap_err();
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(0, InstructionError::Custom(error.into())),
        "{:?}",
        failure.meta.logs
    );
}

#[test]
fn create_room_validates_capacity_and_slot_duration() {
    let mut game = Game::new();
    rejects(
        game.create(game::MIN_PLAYERS - 1, 50).1,
        SnatchersError::InvalidCapacity,
    );
    rejects(
        game.create(game::MAX_PLAYERS + 1, 50).1,
        SnatchersError::InvalidCapacity,
    );
    for duration in [0, 4, 101, u16::MAX] {
        rejects(
            game.create(game::MAX_PLAYERS, duration).1,
            SnatchersError::SlotDurationOutOfRange,
        );
    }
    let (room, result) = game.create(game::MIN_PLAYERS, game::LOCAL_MS_PER_SLOT as u16);
    result.unwrap();

    let state = game.read::<Room>(room);
    assert_eq!(state.id, 0);
    assert_eq!(state.state, RoomState::Lobby);
    assert_eq!(state.max_players, game::MIN_PLAYERS);
    assert_eq!(state.creator, game.admin.pubkey());
    assert!(state.fill_with_bots);
    assert_eq!(u64::from(state.ms_per_slot), game::LOCAL_MS_PER_SLOT);
    assert!(state.players.iter().all(|key| *key == Pubkey::default()));
    assert_eq!(game.read::<Config>(game.config).next_room_id, 1);
    let account = game.svm.get_account(&room).unwrap();
    assert_eq!(
        account.lamports,
        game.svm
            .minimum_balance_for_rent_exemption(account.data.len())
            + snatchers::instructions::create_room::ROOM_SPONSOR_BUFFER_LAMPORTS
    );
    for duration in [5, 10, 100] {
        let (room, result) = game.create(game::MIN_PLAYERS, duration);
        result.unwrap();
        assert_eq!(game.read::<Room>(room).ms_per_slot, duration);
    }
}

#[test]
fn creature_ids_use_the_room_id_and_a_checked_local_sequence() {
    let mut game = Game::new();
    let (first, result) = game.create(game::MIN_PLAYERS, 10);
    result.unwrap();
    let (second, result) = game.create(game::MIN_PLAYERS, 10);
    result.unwrap();
    let mut first = game.read::<Room>(first);
    let mut second = game.read::<Room>(second);
    assert_eq!(first.allocate_creature_id().unwrap(), 0);
    assert_eq!(first.allocate_creature_id().unwrap(), 1);
    assert_eq!(second.allocate_creature_id().unwrap(), 1 << 32);
    assert_eq!(second.allocate_creature_id().unwrap(), (1 << 32) | 1);
    assert_eq!(game.read::<Config>(game.config).next_creature_id, 0);

    first.next_creature_seq = u32::MAX;
    assert!(first.allocate_creature_id().is_err());
    assert_eq!(first.next_creature_seq, u32::MAX);
    let mut config = game.read::<Config>(game.config);
    config.next_room_id = u64::from(u32::MAX);
    game.write(game.config, &config);
    game.create(game::MIN_PLAYERS, 10).1.unwrap();
    rejects(
        game.create(game::MIN_PLAYERS, 10).1,
        SnatchersError::CounterOverflow,
    );
}

#[test]
fn join_six_players_and_reject_seventh() {
    let mut game = Game::new();
    let (room, result) = game.create(game::MAX_PLAYERS, 50);
    result.unwrap();
    let mut authorities = Vec::new();
    for base in game::BASES {
        let player = game.funded_player();
        let authority = player.pubkey();
        game.join(room, &player, base.index).unwrap();
        let player = game.read::<PlayerState>(player_pda(room, authority));
        assert_eq!(player.room, room);
        assert_eq!(player.authority, authority);
        assert_eq!(player.base_idx, base.index);
        assert_eq!((player.x, player.y), (base.spawn.x, base.spawn.y));
        assert_eq!(player.cash, game::STARTING_CASH_MILLI);
        let base = game.read::<Base>(base_pda(room, base.index));
        assert_eq!(base.room, room);
        assert_eq!(base.owner, authority);
        assert!(base.pedestals.iter().all(Option::is_none));
        authorities.push(authority);
    }

    let seventh = game.funded_player();
    rejects(game.join(room, &seventh, 0), SnatchersError::RoomFull);
    assert_eq!(game.read::<Room>(room).players.as_slice(), authorities);
    assert!(game
        .svm
        .get_account(&player_pda(room, seventh.pubkey()))
        .is_none());
}

#[test]
fn join_rejects_duplicate_base_and_duplicate_authority() {
    let mut game = Game::new();
    let (room, result) = game.create(game::MAX_PLAYERS, 50);
    result.unwrap();
    let first = game.funded_player();
    let second = game.funded_player();
    game.join(room, &first, 0).unwrap();
    rejects(game.join(room, &second, 0), SnatchersError::BaseOccupied);
    rejects(game.join(room, &first, 1), SnatchersError::AlreadyJoined);
    rejects(
        game.join(room, &second, game::MAX_PLAYERS),
        SnatchersError::InvalidBase,
    );
    assert_eq!(game.read::<Base>(base_pda(room, 0)).owner, first.pubkey());
    game.join(room, &second, 1).unwrap();
}

fn join_roster(game: &mut Game, room: Pubkey) -> Vec<Seat> {
    join_seats(game, room, [0, 1, 3, 5])
}

fn join_seats(game: &mut Game, room: Pubkey, indices: impl IntoIterator<Item = u8>) -> Vec<Seat> {
    indices
        .into_iter()
        .map(|index| {
            let signer = game.funded_player();
            game.join(room, &signer, index).unwrap();
            (
                index,
                player_pda(room, signer.pubkey()),
                base_pda(room, index),
            )
        })
        .collect()
}

fn set_owner(game: &mut Game, key: Pubkey, owner: Pubkey) {
    let mut info = game.svm.get_account(&key).unwrap();
    info.owner = owner;
    game.svm.set_account(key, info).unwrap();
}

fn set_time(game: &mut Game, unix_timestamp: i64) {
    let mut clock = game.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = unix_timestamp;
    game.svm.set_sysvar(&clock);
}

fn start_round(game: &mut Game, room: Pubkey) -> TxResult {
    let ix = build(
        accounts::StartRound {
            creator: game.admin.pubkey(),
            room,
        },
        instruction::StartRound {},
    );
    send(&mut game.svm, &game.admin, ix)
}

#[test]
fn delegation_requires_a_ready_roster() {
    let mut game = Game::new();
    let (room, result) = game.create(game::MAX_PLAYERS, 50);
    result.unwrap();
    let player = game.funded_player();
    game.join(room, &player, 0).unwrap();
    let player = player_pda(room, player.pubkey());
    let base = base_pda(room, 0);
    let creator = game.admin.pubkey();
    let validator = DEVNET_EU;
    let derive = |seed: &[u8], target: Pubkey| {
        Pubkey::find_program_address(&[seed, target.as_ref()], &DELEGATION_PROGRAM_ID).0
    };
    let ix_player = build(
        accounts::DelegatePlayer {
            creator,
            room,
            player,
            validator,
            owner_program: ID,
            delegation_program: DELEGATION_PROGRAM_ID,
            system_program: system_program::ID,
            buffer_player: pda(&[b"buffer", player.as_ref()]),
            delegation_record_player: derive(b"delegation", player),
            delegation_metadata_player: derive(b"delegation-metadata", player),
        },
        instruction::DelegatePlayer { base_idx: 0 },
    );
    let ix_base = build(
        accounts::DelegateBase {
            creator,
            room,
            base,
            validator,
            owner_program: ID,
            delegation_program: DELEGATION_PROGRAM_ID,
            system_program: system_program::ID,
            buffer_base: pda(&[b"buffer", base.as_ref()]),
            delegation_record_base: derive(b"delegation", base),
            delegation_metadata_base: derive(b"delegation-metadata", base),
        },
        instruction::DelegateBase { base_idx: 0 },
    );
    for ix in [ix_player, ix_base] {
        rejects(
            send(&mut game.svm, &game.admin, ix),
            SnatchersError::NotEnoughPlayers,
        );
    }
    assert!(!game.read::<Room>(room).roster_sealed());
    assert_eq!(game.svm.get_account(&player).unwrap().owner, ID);
    assert_eq!(game.svm.get_account(&base).unwrap().owner, ID);
}

#[test]
fn rooms_run_only_on_public_validators_with_their_slot_duration() {
    const DEVNET_US: Pubkey = pubkey!("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd");
    const LOCAL: Pubkey = pubkey!("mAGicPQYBMvcYveUZA5F5UNNwyHvfYh5xkLS2Fr1mev");
    let devnet_ms = game::DEVNET_MS_PER_SLOT as u16;
    for (validator, ms_per_slot, error) in [
        (DEVNET_EU, 100, Some(SnatchersError::SlotDurationMismatch)),
        (
            Pubkey::new_unique(),
            devnet_ms,
            Some(SnatchersError::InvalidValidator),
        ),
        (LOCAL, devnet_ms, Some(SnatchersError::InvalidValidator)),
        (DEVNET_EU, devnet_ms, None),
        (DEVNET_US, devnet_ms, None),
    ] {
        let mut game = Game::new();
        let (room, result) = game.create(game::MAX_PLAYERS, ms_per_slot);
        result.unwrap();
        let seats = join_roster(&mut game, room);
        let (base_idx, _, base) = seats[0];
        let derive = |seed: &[u8]| {
            Pubkey::find_program_address(&[seed, base.as_ref()], &DELEGATION_PROGRAM_ID).0
        };
        let ix = build(
            accounts::DelegateBase {
                creator: game.admin.pubkey(),
                room,
                base,
                validator,
                owner_program: ID,
                delegation_program: DELEGATION_PROGRAM_ID,
                system_program: system_program::ID,
                buffer_base: pda(&[b"buffer", base.as_ref()]),
                delegation_record_base: derive(b"delegation"),
                delegation_metadata_base: derive(b"delegation-metadata"),
            },
            instruction::DelegateBase { base_idx },
        );
        let result = send(&mut game.svm, &game.admin, ix);
        if let Some(error) = error {
            rejects(result, error);
        } else {
            // The delegation program isn't loaded here, so the transaction fails past the check.
            let logs = result.unwrap_err().meta.logs.join("\n");
            assert!(!logs.contains("SlotDurationMismatch"), "{logs}");
        }
    }
}

#[test]
fn sealed_roster_rejects_joins_and_start_requires_both_complete_masks() {
    let mut game = Game::new();
    let (room, result) = game.create(game::MAX_PLAYERS, 50);
    result.unwrap();
    join_roster(&mut game, room);
    let mut state = game.read::<Room>(room);
    state.validator = Pubkey::new_unique();
    state.delegation_deadline_unix_ts = 120;
    state.delegated_players = 1;
    game.write(room, &state);
    let late = game.funded_player();
    rejects(game.join(room, &late, 2), SnatchersError::NotInLobby);
    assert!(game
        .svm
        .get_account(&player_pda(room, late.pubkey()))
        .is_none());

    state.delegation_complete = true;
    state.delegated_players = state.occupied_seats();
    state.delegated_bases = state.occupied_seats() & !1;
    game.write(room, &state);
    rejects(
        start_round(&mut game, room),
        SnatchersError::IncompleteDelegation,
    );
    state.delegated_players |= 1 << 2;
    state.delegated_bases = state.occupied_seats();
    game.write(room, &state);
    rejects(
        start_round(&mut game, room),
        SnatchersError::IncompleteDelegation,
    );
    state.delegated_players = state.occupied_seats();
    game.write(room, &state);
    set_time(&mut game, 120);
    rejects(
        start_round(&mut game, room),
        SnatchersError::LobbyDelegationExpired,
    );
    set_time(&mut game, 119);
    start_round(&mut game, room).unwrap();
    assert_eq!(game.read::<Room>(room).state, RoomState::Running);
}

fn release_ix(
    room: Pubkey,
    signer: &Keypair,
    instruction: impl InstructionData,
    targets: &[Pubkey],
) -> Instruction {
    let mut ix = build(
        accounts::ReleaseRoomAccounts {
            payer: signer.pubkey(),
            room,
            magic_context: MAGIC_CONTEXT_ID,
            magic_program: MAGIC_PROGRAM_ID,
        },
        instruction,
    );
    ix.accounts
        .extend(targets.iter().map(|key| AccountMeta::new(*key, false)));
    ix
}

fn finalize_room(game: &mut Game, caller: &Keypair, room: Pubkey, targets: &[Pubkey]) -> TxResult {
    let mut ix = build(
        accounts::FinalizeRoom {
            creator: game.admin.pubkey(),
            room,
        },
        instruction::FinalizeRoom {},
    );
    ix.accounts.extend(
        targets
            .iter()
            .map(|key| AccountMeta::new_readonly(*key, false)),
    );
    send(&mut game.svm, caller, ix)
}

fn assert_reached_magic_cpi(result: TxResult) {
    // LiteSVM has no MagicBlock scheduler. A fixture program at the Magic address
    // deliberately rejects the CPI, letting us verify routing and retry behavior.
    let failure = result.unwrap_err();
    let invoke = format!("Program {MAGIC_PROGRAM_ID} invoke [2]");
    assert!(
        failure.meta.logs.contains(&invoke),
        "{:?}",
        failure.meta.logs
    );
}

#[test]
fn settlement_batches_can_retry_until_all_l1_owners_return() {
    let mut game = Game::new();
    load_program(&mut game.svm, MAGIC_PROGRAM_ID);
    let (room, result) = game.create(game::MAX_PLAYERS, 50);
    result.unwrap();
    let seats = join_roster(&mut game, room);
    let caller = game.funded_player();
    let mut state = game.read::<Room>(room);
    state.validator = Pubkey::new_unique();
    state.state = RoomState::Running;
    state.delegation_complete = true;
    state.delegated_players = state.occupied_seats();
    state.delegated_bases = state.occupied_seats();
    state.end_slot = 10;
    game.write(room, &state);

    let mut end = build(
        accounts::EndRound {
            payer: caller.pubkey(),
            room,
        },
        instruction::EndRound {},
    );
    end.accounts.extend(
        seats
            .iter()
            .flat_map(|&(_, player, base)| [player, base])
            .map(|key| AccountMeta::new(key, false)),
    );
    game.svm.warp_to_slot(9);
    rejects(
        send(&mut game.svm, &caller, end.clone()),
        SnatchersError::RoundStillRunning,
    );
    game.svm.warp_to_slot(10);
    send(&mut game.svm, &caller, end).unwrap();
    assert_eq!(game.read::<Room>(room).state, RoomState::Settling);

    let (idx, player, base) = seats[0];
    let first = release_ix(
        room,
        &caller,
        instruction::SettleRound {
            player_mask: 1 << idx,
            base_mask: 1 << idx,
        },
        &[player, base],
    );
    let room_only = release_ix(
        room,
        &caller,
        instruction::SettleRound {
            player_mask: 0,
            base_mask: 0,
        },
        &[room],
    );
    assert_reached_magic_cpi(send(&mut game.svm, &caller, first.clone()));
    assert_reached_magic_cpi(send(&mut game.svm, &caller, room_only.clone()));
    let too_large = release_ix(
        room,
        &caller,
        instruction::SettleRound {
            player_mask: 0b11,
            base_mask: 1,
        },
        &[player, base, seats[1].1],
    );
    rejects(
        send(&mut game.svm, &caller, too_large),
        SnatchersError::InvalidSettlementBatch,
    );
    let wrong_account = release_ix(
        room,
        &caller,
        instruction::SettleRound {
            player_mask: 1,
            base_mask: 0,
        },
        &[base],
    );
    rejects(
        send(&mut game.svm, &caller, wrong_account),
        SnatchersError::InvalidRoomAccounts,
    );

    let all = seats
        .iter()
        .flat_map(|(_, player, base)| [*player, *base])
        .collect::<Vec<_>>();
    rejects(
        finalize_room(&mut game, &caller, room, &all),
        SnatchersError::SettlementPending,
    );
    // Model the L1 callback clearing the room flag and one later seat batch still on the ER.
    let mut state = game.read::<Room>(room);
    state.delegation_complete = false;
    game.write(room, &state);
    // If that commit never reached L1, the room-only batch must be accepted again.
    assert_reached_magic_cpi(send(&mut game.svm, &caller, room_only));
    let outstanding_base = seats[1].2;
    set_owner(&mut game, outstanding_base, DELEGATION_PROGRAM_ID);
    rejects(
        finalize_room(&mut game, &caller, room, &all),
        SnatchersError::SettlementPending,
    );
    rejects(
        finalize_room(&mut game, &caller, room, &all[..all.len() - 1]),
        SnatchersError::InvalidRoomAccounts,
    );
    assert_eq!(game.read::<Room>(room).state, RoomState::Settling);
    assert_reached_magic_cpi(send(&mut game.svm, &caller, first));
    let retry = release_ix(
        room,
        &caller,
        instruction::SettleRound {
            player_mask: 0,
            base_mask: 1 << seats[1].0,
        },
        &[outstanding_base],
    );
    // Model the account owner seen by the ER while the L1 delegation is in flight.
    set_owner(&mut game, outstanding_base, ID);
    assert_reached_magic_cpi(send(&mut game.svm, &caller, retry));
    finalize_room(&mut game, &caller, room, &all).unwrap();
    assert_eq!(game.read::<Room>(room).state, RoomState::Ended);
}

#[test]
fn anyone_can_recover_a_partially_delegated_lobby_after_the_timeout() {
    let mut game = Game::new();
    load_program(&mut game.svm, MAGIC_PROGRAM_ID);
    let (room, result) = game.create(game::MAX_PLAYERS, 50);
    result.unwrap();
    let seats = join_roster(&mut game, room);
    let caller = game.funded_player();
    let mut state = game.read::<Room>(room);
    state.validator = Pubkey::new_unique();
    state.delegation_deadline_unix_ts = 120;
    state.delegated_players = 1 << seats[0].0;
    state.delegated_bases = 1 << seats[1].0;
    game.write(room, &state);
    let targets = [seats[0].1, seats[1].2];
    let abort = release_ix(
        room,
        &caller,
        instruction::AbortRoom {
            player_mask: state.delegated_players,
            base_mask: state.delegated_bases,
        },
        &targets,
    );
    set_time(&mut game, 119);
    rejects(
        send(&mut game.svm, &caller, abort.clone()),
        SnatchersError::LobbyAbortNotReady,
    );
    rejects(
        finalize_room(&mut game, &caller, room, &targets),
        SnatchersError::LobbyAbortNotReady,
    );
    set_time(&mut game, 120);
    assert_reached_magic_cpi(send(&mut game.svm, &caller, abort));
    set_owner(&mut game, targets[1], DELEGATION_PROGRAM_ID);
    rejects(
        finalize_room(&mut game, &caller, room, &targets),
        SnatchersError::SettlementPending,
    );
    set_owner(&mut game, targets[1], ID);
    let rent = game.svm.get_account(&room).unwrap().lamports;
    let creator_balance = game.svm.get_balance(&game.admin.pubkey()).unwrap();
    finalize_room(&mut game, &caller, room, &targets).unwrap();
    assert!(game.svm.get_account(&room).is_none());
    assert_eq!(
        game.svm.get_balance(&game.admin.pubkey()).unwrap(),
        creator_balance + rent
    );
}

struct Movement {
    game: Game,
    room: Pubkey,
    authority: Keypair,
    player: Pubkey,
    rival: Pubkey,
}

impl Movement {
    fn new(ms_per_slot: u16) -> Self {
        let mut game = Game::new();
        let (room, result) = game.create(game::MAX_PLAYERS, ms_per_slot);
        result.unwrap();
        let authority = game.funded_player();
        let rival_authority = game.funded_player();
        game.join(room, &authority, 0).unwrap();
        let rival_index = game::MAX_PLAYERS - 1;
        game.join(room, &rival_authority, rival_index).unwrap();
        let player = player_pda(room, authority.pubkey());
        let rival = base_pda(room, rival_index);

        // The lifecycle test drives real delegation. Here we control the room state and ER slot.
        let mut state = game.read::<Room>(room);
        state.state = RoomState::Running;
        state.start_slot = 1;
        state.end_slot = u64::MAX;
        game.write(room, &state);
        game.svm.warp_to_slot(1);
        Self {
            game,
            room,
            authority,
            player,
            rival,
        }
    }

    fn step(&mut self, x: u16, y: u16, client_sequence: u64) -> TxResult {
        self.step_with_base(x, y, client_sequence, None)
    }

    fn step_with_base(
        &mut self,
        x: u16,
        y: u16,
        client_sequence: u64,
        rival_base: Option<Pubkey>,
    ) -> TxResult {
        let ix = build(
            accounts::MovePlayer {
                payer: self.authority.pubkey(),
                room: self.room,
                player: self.player,
                session_token: None,
                rival_base,
            },
            instruction::MovePlayer {
                x,
                y,
                client_sequence,
            },
        );
        send(&mut self.game.svm, &self.authority, ix)
    }

    fn state(&self) -> PlayerState {
        self.game.read(self.player)
    }

    fn position(&mut self, x: u16, y: u16) {
        let mut state = self.state();
        (state.x, state.y) = (x, y);
        self.game.write(self.player, &state);
    }

    fn carry(&mut self) {
        let mut state = self.state();
        state.carrying = Some(Carried {
            creature: CreatureRec {
                id: 0,
                species: game::SPECIES_PEBBLEHOG,
                rarity: game::RARITY_COMMON,
                mutation: game::MUTATION_NONE,
                price: 0,
                income_milli: 0,
                original_buyer: state.authority,
                steal_count: 0,
            },
            from_base: state.base_idx,
            from_pedestal: 0,
            kind: CarryKind::Bought,
        });
        self.game.write(self.player, &state);
    }

    fn warp(&mut self, slot: u64) {
        self.game.svm.warp_to_slot(slot);
    }
}

#[test]
fn session_validation_errors_use_not_owner() {
    let mut movement = Movement::new(50);
    let session = movement.game.funded_player();
    let player = movement.state();
    let (valid_pda, _) = Pubkey::find_program_address(
        &[
            SessionTokenV2::SEED_PREFIX.as_bytes(),
            ID.as_ref(),
            session.pubkey().as_ref(),
            player.authority.as_ref(),
        ],
        &session_keys::ID,
    );
    let make_move = |session_token| {
        build(
            accounts::MovePlayer {
                payer: session.pubkey(),
                room: movement.room,
                player: movement.player,
                session_token,
                rival_base: None,
            },
            instruction::MovePlayer {
                x: player.x + 1,
                y: player.y,
                client_sequence: 1,
            },
        )
    };
    rejects(
        send(&mut movement.game.svm, &session, make_move(None)),
        SnatchersError::NotOwner,
    );

    set_time(&mut movement.game, 100);
    let wrong_pda = movement.game.funded_player().pubkey();
    let mut fixture = movement.game.svm.get_account(&wrong_pda).unwrap();
    fixture.owner = session_keys::ID;
    let token = SessionTokenV2 {
        authority: player.authority,
        target_program: ID,
        session_signer: session.pubkey(),
        fee_payer: session.pubkey(),
        valid_until: 100,
    };
    token.try_serialize(&mut fixture.data).unwrap();
    movement
        .game
        .svm
        .set_account(wrong_pda, fixture.clone())
        .unwrap();
    rejects(
        send(&mut movement.game.svm, &session, make_move(Some(wrong_pda))),
        SnatchersError::NotOwner,
    );
    movement
        .game
        .svm
        .set_account(valid_pda, fixture.clone())
        .unwrap();
    rejects(
        send(&mut movement.game.svm, &session, make_move(Some(valid_pda))),
        SnatchersError::NotOwner,
    );

    fixture.data.clear();
    SessionTokenV2 {
        valid_until: 101,
        ..token
    }
    .try_serialize(&mut fixture.data)
    .unwrap();
    movement.game.svm.set_account(valid_pda, fixture).unwrap();
    send(&mut movement.game.svm, &session, make_move(Some(valid_pda))).unwrap();
    assert_eq!(movement.state().x, player.x + 1);
}

#[test]
fn movement_rejects_closed_round_stun_wall_bounds_and_oversize_step() {
    let mut test = Movement::new(game::LOCAL_MS_PER_SLOT as u16);
    let spawn = game::BASES[0].spawn;
    let mut room = test.game.read::<Room>(test.room);
    room.state = RoomState::Lobby;
    test.game.write(test.room, &room);
    rejects(
        test.step(spawn.x + 1, spawn.y, 1),
        SnatchersError::RoundNotRunning,
    );
    room.state = RoomState::Running;
    room.end_slot = 2;
    test.game.write(test.room, &room);

    let mut player = test.state();
    player.stunned_until_slot = 2;
    test.game.write(test.player, &player);
    rejects(test.step(spawn.x + 1, spawn.y, 1), SnatchersError::Stunned);
    test.warp(2);
    rejects(
        test.step(spawn.x + 1, spawn.y, 1),
        SnatchersError::RoundNotRunning,
    );
    room.end_slot = u64::MAX;
    test.game.write(test.room, &room);

    rejects(
        test.step(spawn.x + game::MAX_STEP_PX + 1, spawn.y, 1),
        SnatchersError::TooFast,
    );
    rejects(test.step(u16::MAX, u16::MAX, 1), SnatchersError::InWall);
    let wall_x = game::BASES[0].interior_px_rect.x - 1;
    test.position(wall_x + 1, spawn.y);
    rejects(test.step(wall_x, spawn.y, 1), SnatchersError::InWall);
    assert_eq!(test.state().last_move_sequence, 0);
    test.step(wall_x + 2, spawn.y, 1).unwrap();
}

#[test]
fn locked_rival_door_requires_the_correct_base_and_allows_exit() {
    let mut test = Movement::new(game::LOCAL_MS_PER_SLOT as u16);
    let rival = game::BASES[usize::from(game::MAX_PLAYERS - 1)];
    let x = rival.spawn.x;
    let line = rival.door.line.y1;
    test.position(x, line - 1);

    rejects(test.step(x, line, 1), SnatchersError::InvalidRoomAccounts);
    rejects(
        test.step_with_base(x, line, 1, Some(base_pda(test.room, 0))),
        SnatchersError::InvalidRoomAccounts,
    );
    let mut base = test.game.read::<Base>(test.rival);
    base.lock_until_slot = 5;
    test.game.write(test.rival, &base);
    rejects(
        test.step_with_base(x, line, 1, Some(test.rival)),
        SnatchersError::DoorLocked,
    );
    test.position(x, line);
    test.step(x, line - 1, 1).unwrap();
    test.warp(5);
    test.step_with_base(x, line, 2, Some(test.rival)).unwrap();
}

#[test]
fn movement_cannot_cut_through_a_wall_at_a_door_corner() {
    let mut test = Movement::new(game::DEVNET_MS_PER_SLOT as u16);
    let door = game::BASES[0].door.px_rect;
    let from = (door.x - 1, door.y + door.h);
    let to = (door.x, door.y + door.h - 1);
    assert!(!game::is_wall_px(from.0, from.1));
    assert!(!game::is_wall_px(to.0, to.1));
    test.position(from.0, from.1);
    rejects(test.step(to.0, to.1, 1), SnatchersError::InWall);
    test.step(to.0, from.1, 2).unwrap();
    test.step(to.0, to.1, 3).unwrap();
}

#[test]
fn valid_path_crosses_the_arena_between_base_spawns() {
    let mut test = Movement::new(game::LOCAL_MS_PER_SLOT as u16);
    let destination = game::BASES[usize::from(game::MAX_PLAYERS - 1)].spawn;
    let mut sequence = 0;
    let mut position = game::BASES[0].spawn;
    let stride = game::BASE_SPEED_PX_PER_SEC / game::CLIENT_SEND_RATE_HZ;
    let slots = game::ms_to_slots(game::CLIENT_SEND_INTERVAL_MS, game::LOCAL_MS_PER_SLOT);
    let waypoints = [
        (position.x, game::BELT_START_PX.y),
        (destination.x, game::BELT_END_PX.y),
        (destination.x, destination.y),
    ];

    for (x, y) in waypoints {
        while (position.x, position.y) != (x, y) {
            position.x += x.saturating_sub(position.x).min(stride);
            position.y += y.saturating_sub(position.y).min(stride);
            sequence += 1;
            test.warp(1 + sequence * slots);
            test.step_with_base(position.x, position.y, sequence, Some(test.rival))
                .unwrap();
        }
    }
    let final_state = test.state();
    assert_eq!(
        (final_state.x, final_state.y),
        (destination.x, destination.y)
    );
    assert_eq!(final_state.last_move_slot, 1 + sequence * slots);
}

#[test]
fn dropped_updates_reconcile_in_steps_and_stale_updates_do_not_move_the_player() {
    for carrying in [false, true] {
        let mut test = Movement::new(game::DEVNET_MS_PER_SLOT as u16);
        let spawn = game::BASES[0].spawn;
        if carrying {
            test.carry();
        }
        // One 100 ms update at full speed; the carrying clamp is ceil(32 px × 0.75).
        let cadence = if carrying { 15 } else { 20 };
        let clamp = if carrying { 24 } else { game::MAX_STEP_PX };
        for gap in [2, 3] {
            let slot = 1 + u64::from(gap) * 100;
            test.warp(slot);
            rejects(
                test.step(spawn.x + (gap * cadence), spawn.y, slot),
                SnatchersError::TooFast,
            );
            test.step(spawn.x + clamp, spawn.y, slot).unwrap();
            let before = test.state();
            rejects(
                test.step(spawn.x + cadence, spawn.y, slot - 1),
                SnatchersError::StaleMove,
            );
            let after = test.state();
            assert_eq!((after.x, after.y), (before.x, before.y));
            assert_eq!(after.moves_in_window, before.moves_in_window);
            test.step(spawn.x, spawn.y, slot + 1).unwrap();
        }
    }
}

#[test]
fn rolling_count_accepts_jitter_and_expiration_in_both_environments() {
    for ms_per_slot in [game::LOCAL_MS_PER_SLOT, game::DEVNET_MS_PER_SLOT] {
        let mut test = Movement::new(ms_per_slot as u16);
        let spawn = game::BASES[0].spawn;
        let window = game::ms_to_slots(1_000, ms_per_slot);
        for sequence in 1..=12 {
            test.warp(1 + (sequence - 1) / 3);
            test.step(spawn.x + (sequence % 2) as u16, spawn.y, sequence)
                .unwrap();
        }
        test.warp(window);
        rejects(test.step(spawn.x + 1, spawn.y, 13), SnatchersError::TooFast);
        test.warp(window + 1);
        test.step(spawn.x + 1, spawn.y, 13).unwrap();
        assert_eq!(test.state().moves_in_window, 10);
    }
}

#[test]
fn rolling_distance_rejects_boundary_bursts_and_tightens_on_pickup() {
    let mut test = Movement::new(game::DEVNET_MS_PER_SLOT as u16);
    let spawn = game::BASES[0].spawn;
    let window = game::ms_to_slots(1_000, game::DEVNET_MS_PER_SLOT);
    for sequence in 1..=7 {
        test.warp(sequence);
        test.step(
            spawn.x + (sequence % 2) as u16 * game::MAX_STEP_PX,
            spawn.y,
            sequence,
        )
        .unwrap();
    }
    test.warp(window);
    test.step(spawn.x + 16, spawn.y, 8).unwrap();
    rejects(test.step(spawn.x + 17, spawn.y, 9), SnatchersError::TooFast);
    test.warp(window + 1);
    test.step(spawn.x + 17, spawn.y, 9).unwrap();

    test.carry();
    rejects(
        test.step(spawn.x + 18, spawn.y, 10),
        SnatchersError::TooFast,
    );
    test.warp(2 * window + 1);
    // The carrying step limit is 24 px.
    rejects(
        test.step(spawn.x + 42, spawn.y, 10),
        SnatchersError::TooFast,
    );
    for sequence in 10..=16 {
        let x = if sequence % 2 == 0 {
            spawn.x + 37
        } else {
            spawn.x + 17
        };
        test.step(x, spawn.y, sequence).unwrap();
    }
    // 140 px so far; 24 + 16 more reaches the 180 px carrying budget exactly.
    test.step(spawn.x + 13, spawn.y, 17).unwrap();
    test.step(spawn.x + 29, spawn.y, 18).unwrap();
    rejects(
        test.step(spawn.x + 30, spawn.y, 19),
        SnatchersError::TooFast,
    );
}

fn running_round(game: &mut Game, ms_per_slot: u16) -> (Pubkey, Vec<Seat>) {
    let (room, result) = game.create(game::MAX_PLAYERS, ms_per_slot);
    result.unwrap();
    let seats = join_seats(game, room, 0..game::MAX_PLAYERS);
    let mut state = game.read::<Room>(room);
    state.validator = Pubkey::new_unique();
    state.delegation_complete = true;
    state.delegated_players = state.occupied_seats();
    state.delegated_bases = state.occupied_seats();
    state.delegation_deadline_unix_ts = i64::MAX;
    game.write(room, &state);
    start_round(game, room).unwrap();
    (room, seats)
}

fn seat_metas(seats: &[Seat]) -> impl Iterator<Item = AccountMeta> + '_ {
    seats
        .iter()
        .flat_map(|&(_, player, base)| [player, base])
        .map(|key| AccountMeta::new(key, false))
}

fn crank_tick(room: Pubkey, seats: &[Seat]) -> Instruction {
    let mut ix = build(accounts::CrankTick { room }, instruction::CrankTick {});
    ix.accounts.extend(seat_metas(seats));
    ix
}

struct Gameplay {
    game: Game,
    room: Pubkey,
    players: [Keypair; 3],
    seats: Vec<Seat>,
}

impl Gameplay {
    fn new() -> Self {
        let mut game = Game::new();
        let (room, result) = game.create(game::MAX_PLAYERS, game::LOCAL_MS_PER_SLOT as u16);
        result.unwrap();
        let players = std::array::from_fn(|_| game.funded_player());
        let mut seats: Vec<_> = players
            .iter()
            .enumerate()
            .map(|(index, player)| {
                let index = index as u8;
                game.join(room, player, index).unwrap();
                (
                    index,
                    player_pda(room, player.pubkey()),
                    base_pda(room, index),
                )
            })
            .collect();
        seats.extend(join_seats(&mut game, room, 3..game::MAX_PLAYERS));
        let mut state = game.read::<Room>(room);
        state.validator = Pubkey::new_unique();
        state.delegation_complete = true;
        state.delegated_players = state.occupied_seats();
        state.delegated_bases = state.occupied_seats();
        state.delegation_deadline_unix_ts = i64::MAX;
        game.write(room, &state);
        game.svm.warp_to_slot(1);
        start_round(&mut game, room).unwrap();
        Self {
            game,
            room,
            players,
            seats,
        }
    }

    fn update_player(&mut self, index: usize, update: impl FnOnce(&mut PlayerState)) {
        let key = self.seats[index].1;
        let mut state = self.game.read(key);
        update(&mut state);
        self.game.write(key, &state);
    }

    fn send(&mut self, index: usize, ix: Instruction) -> TxResult {
        send(&mut self.game.svm, &self.players[index], ix)
    }

    fn buy(&mut self, belt_slot: u8) -> TxResult {
        self.buy_expected(belt_slot, economy_creature().id)
    }

    fn buy_expected(&mut self, belt_slot: u8, expected_creature_id: u64) -> TxResult {
        let ix = build(
            accounts::Buy {
                payer: self.players[0].pubkey(),
                room: self.room,
                player: self.seats[0].1,
                session_token: None,
            },
            instruction::Buy {
                belt_slot,
                expected_creature_id,
            },
        );
        self.send(0, ix)
    }

    fn pedestal(&mut self, ix: impl InstructionData) -> TxResult {
        let mut ix = build(
            accounts::OwnPedestal {
                payer: self.players[0].pubkey(),
                room: self.room,
                player: self.seats[0].1,
                session_token: None,
                base: self.seats[0].2,
            },
            ix,
        );
        ix.accounts.extend(seat_metas(&self.seats[1..]));
        self.send(0, ix)
    }
}

fn economy_creature() -> CreatureRec {
    CreatureRec {
        id: 73,
        species: game::SPECIES_TOASTRAT,
        rarity: game::RARITY_RARE,
        mutation: game::MUTATION_GOLD,
        price: 60,
        income_milli: 3600,
        original_buyer: Pubkey::default(),
        steal_count: 0,
    }
}

#[test]
fn buy_checks_session_range_stun_cash_slot_and_carry() {
    let mut test = Gameplay::new();
    let creature = economy_creature();
    let mut room = test.game.read::<Room>(test.room);
    room.conveyor[0] = Some(BeltItem {
        creature,
        spawn_slot: 1,
        position: 0,
        from_right: false,
    });
    test.game.write(test.room, &room);

    let unauthorized = build(
        accounts::Buy {
            payer: test.players[1].pubkey(),
            room: test.room,
            player: test.seats[0].1,
            session_token: None,
        },
        instruction::Buy {
            belt_slot: 0,
            expected_creature_id: creature.id,
        },
    );
    rejects(test.send(1, unauthorized), SnatchersError::NotOwner);
    rejects(test.buy(5), SnatchersError::EmptyBeltSlot);
    rejects(test.buy(0), SnatchersError::NotInRange);
    test.game.svm.warp_to_slot(31);
    test.update_player(0, |player| {
        player.x = game::BELT_START_PX.x + 112 + game::TAG_RANGE_PX + 1;
        player.y = game::BELT_START_PX.y;
    });
    rejects(test.buy(0), SnatchersError::NotInRange);
    test.update_player(0, |player| {
        player.x -= 1;
        player.stunned_until_slot = 32;
    });
    rejects(test.buy(0), SnatchersError::Stunned);
    test.update_player(0, |player| {
        player.stunned_until_slot = 31;
        player.cash = 59_999;
    });
    rejects(test.buy(0), SnatchersError::InsufficientCash);
    test.update_player(0, |player| player.cash = 60_000);
    rejects(
        test.buy_expected(0, creature.id - 1),
        SnatchersError::EmptyBeltSlot,
    );
    assert_eq!(test.game.read::<PlayerState>(test.seats[0].1).cash, 60_000);
    test.buy(0).unwrap();
    let player = test.game.read::<PlayerState>(test.seats[0].1);
    let carry = player.carrying.unwrap();
    assert_eq!(player.cash, 0);
    assert_eq!(carry.kind, CarryKind::Bought);
    assert_eq!(carry.creature.id, creature.id);
    assert_eq!(carry.creature.original_buyer, test.players[0].pubkey());
    assert_eq!(test.game.read::<Room>(test.room).conveyor[0], None);
    rejects(test.buy(0), SnatchersError::AlreadyCarrying);

    test.update_player(0, |player| player.carrying = None);
    test.game.write(test.room, &room);
    test.game.svm.warp_to_slot(301);
    rejects(test.buy(0), SnatchersError::EmptyBeltSlot);
}

#[test]
fn place_and_bank_sale_validate_pedestals_and_settle_income_exactly() {
    let mut test = Gameplay::new();
    let base_key = test.seats[0].2;
    let mut base = test.game.read::<Base>(base_key);
    let mut creature = economy_creature();
    creature.original_buyer = test.players[0].pubkey();
    rejects(
        test.pedestal(instruction::Place { pedestal_idx: 0 }),
        SnatchersError::NotCarrying,
    );
    rejects(
        test.pedestal(instruction::Place { pedestal_idx: 6 }),
        SnatchersError::InvalidPedestal,
    );
    rejects(
        test.pedestal(instruction::SellToBank { pedestal_idx: 6 }),
        SnatchersError::InvalidPedestal,
    );
    rejects(
        test.pedestal(instruction::SellToBank { pedestal_idx: 0 }),
        SnatchersError::EmptyPedestal,
    );
    test.update_player(0, |player| {
        player.carrying = Some(Carried {
            creature,
            kind: CarryKind::Bought,
            from_base: 0,
            from_pedestal: u8::MAX,
        });
        player.x = game::BELT_START_PX.x;
        player.y = game::BELT_START_PX.y;
    });
    rejects(
        test.pedestal(instruction::Place { pedestal_idx: 0 }),
        SnatchersError::NotInRange,
    );
    rejects(
        test.pedestal(instruction::SellToBank { pedestal_idx: 0 }),
        SnatchersError::NotInRange,
    );
    test.update_player(0, |player| {
        (player.x, player.y) = (game::BASES[0].spawn.x, game::BASES[0].spawn.y)
    });
    base.pedestals[0] = Some(creature);
    base.reserved_pedestals = 1 << 1;
    base.owner = test.players[1].pubkey();
    test.game.write(base_key, &base);
    rejects(
        test.pedestal(instruction::SellToBank { pedestal_idx: 0 }),
        SnatchersError::NotOwner,
    );
    base.owner = test.players[0].pubkey();
    test.game.write(base_key, &base);
    rejects(
        test.pedestal(instruction::Place { pedestal_idx: 0 }),
        SnatchersError::NoFreePedestal,
    );
    rejects(
        test.pedestal(instruction::Place { pedestal_idx: 1 }),
        SnatchersError::NoFreePedestal,
    );
    base.pedestals[0] = None;
    test.game.write(base_key, &base);

    let rival_key = test.seats[1].2;
    let mut rival = test.game.read::<Base>(rival_key);
    rival.pedestals[0] = Some(creature);
    test.game.write(rival_key, &rival);
    test.game.svm.warp_to_slot(6);
    test.pedestal(instruction::Place { pedestal_idx: 0 })
        .unwrap();
    assert_eq!(
        test.game.read::<Base>(base_key).pedestals[0],
        Some(creature)
    );
    assert!(test
        .game
        .read::<PlayerState>(test.seats[0].1)
        .carrying
        .is_none());
    test.game.svm.warp_to_slot(11);
    test.pedestal(instruction::SellToBank { pedestal_idx: 0 })
        .unwrap();
    assert_eq!(test.game.read::<Base>(base_key).pedestals[0], None);
    // Toastrat Rare Gold: 30 * 2 * 2 * 70%, plus 250 ms of 3.6 cash/s.
    assert_eq!(
        test.game.read::<PlayerState>(test.seats[0].1).cash,
        120_000 + 84_000 + 900
    );
    assert_eq!(
        test.game.read::<PlayerState>(test.seats[1].1).cash,
        120_000 + 1800
    );
}

impl Gameplay {
    fn set_pedestal(&mut self, seat: usize, index: usize, creature: CreatureRec) {
        let key = self.seats[seat].2;
        let mut base = self.game.read::<Base>(key);
        base.pedestals[index] = Some(creature);
        self.game.write(key, &base);
    }

    fn position(&mut self, seat: usize, point: game::PointPx) {
        self.update_player(seat, |player| (player.x, player.y) = (point.x, point.y));
    }

    fn other_seats(
        &self,
        first: usize,
        second: Option<usize>,
    ) -> impl Iterator<Item = AccountMeta> + '_ {
        self.seats
            .iter()
            .filter(move |&&(index, _, _)| {
                usize::from(index) != first && Some(usize::from(index)) != second
            })
            .flat_map(|&(_, player, base)| {
                [
                    AccountMeta::new(player, false),
                    AccountMeta::new(base, false),
                ]
            })
    }

    fn raid(&mut self, first: usize, second: usize, ix: impl InstructionData) -> TxResult {
        let ix = self.raid_ix(first, second, ix);
        self.send(first, ix)
    }

    fn raid_ix(&self, first: usize, second: usize, ix: impl InstructionData) -> Instruction {
        let mut ix = build(
            accounts::Raid {
                payer: self.players[first].pubkey(),
                room: self.room,
                player: self.seats[first].1,
                session_token: None,
                base: self.seats[first].2,
                rival_player: self.seats[second].1,
                rival_base: self.seats[second].2,
            },
            ix,
        );
        ix.accounts.extend(self.other_seats(first, Some(second)));
        ix
    }

    fn grab(&mut self, victim: usize, pedestal_idx: u8) -> TxResult {
        self.raid(
            0,
            victim,
            instruction::Grab {
                base_idx: victim as u8,
                pedestal_idx,
            },
        )
    }

    fn step(&mut self, point: game::PointPx, client_sequence: u64) -> TxResult {
        let ix = build(
            accounts::MovePlayer {
                payer: self.players[0].pubkey(),
                room: self.room,
                player: self.seats[0].1,
                session_token: None,
                rival_base: None,
            },
            instruction::MovePlayer {
                x: point.x,
                y: point.y,
                client_sequence,
            },
        );
        self.send(0, ix)
    }

    fn deposit(&mut self, victim: Option<usize>) -> TxResult {
        let ix = self.deposit_ix(victim);
        self.send(0, ix)
    }

    /// The last 8 accounts are the player and base of the 4 seats that aren't named.
    fn rejects_wrong_seat_accounts(&mut self, ix: &Instruction) {
        let first = ix.accounts.len() - 8;
        let mut missing = ix.clone();
        missing.accounts.truncate(first + 6);
        let mut swapped = ix.clone();
        swapped.accounts.swap(first, first + 2);
        let mut duplicated = ix.clone();
        duplicated.accounts[first + 2] = duplicated.accounts[first].clone();
        duplicated.accounts[first + 3] = duplicated.accounts[first + 1].clone();
        let mut read_only = ix.clone();
        read_only.accounts[first].is_writable = false;
        for (name, ix) in [
            ("missing", missing),
            ("swapped", swapped),
            ("duplicated", duplicated),
            ("read-only", read_only),
        ] {
            assert!(self.send(0, ix).is_err(), "{name}");
        }
    }

    /// Writes a valid session token for a seat and returns its address.
    fn session_token(&mut self, seat: usize, session: &Keypair) -> Pubkey {
        let authority = self.players[seat].pubkey();
        let (key, _) = Pubkey::find_program_address(
            &[
                SessionTokenV2::SEED_PREFIX.as_bytes(),
                ID.as_ref(),
                session.pubkey().as_ref(),
                authority.as_ref(),
            ],
            &session_keys::ID,
        );
        let mut account = self.game.svm.get_account(&session.pubkey()).unwrap();
        account.owner = session_keys::ID;
        SessionTokenV2 {
            authority,
            target_program: ID,
            session_signer: session.pubkey(),
            fee_payer: session.pubkey(),
            valid_until: i64::MAX,
        }
        .try_serialize(&mut account.data)
        .unwrap();
        self.game.svm.set_account(key, account).unwrap();
        key
    }

    fn deposit_ix(&self, victim: Option<usize>) -> Instruction {
        let mut ix = build(
            accounts::Deposit {
                payer: self.players[0].pubkey(),
                room: self.room,
                player: self.seats[0].1,
                session_token: None,
                base: self.seats[0].2,
                victim_player: victim.map(|index| self.seats[index].1),
                victim_base: victim.map(|index| self.seats[index].2),
                magic_program: MAGIC_PROGRAM_ID,
                magic_context: MAGIC_CONTEXT_ID,
            },
            instruction::Deposit {},
        );
        ix.accounts.extend(self.other_seats(0, victim));
        ix
    }

    fn drop_carry(&mut self, victim: Option<usize>) -> TxResult {
        let mut ix = build(
            accounts::DropCreature {
                payer: self.players[0].pubkey(),
                room: self.room,
                player: self.seats[0].1,
                session_token: None,
                base: self.seats[0].2,
                victim_player: victim.map(|index| self.seats[index].1),
                victim_base: victim.map(|index| self.seats[index].2),
            },
            instruction::Drop {},
        );
        if victim.is_some() {
            ix.accounts.extend(self.other_seats(0, victim));
        }
        self.send(0, ix)
    }
}

#[test]
fn grab_reserves_victim_pedestal_and_only_the_nearby_owner_can_tag() {
    let mut test = Gameplay::new();
    let creature = economy_creature();
    let victim = &game::BASES[1];
    let target = victim.pedestals[0].px;
    test.set_pedestal(1, 0, creature);

    rejects(
        test.raid(
            0,
            1,
            instruction::Grab {
                base_idx: 0,
                pedestal_idx: 0,
            },
        ),
        SnatchersError::NotOwner,
    );
    rejects(test.grab(1, 0), SnatchersError::NotInRange);
    let far = game::PointPx {
        x: target.x + 41,
        y: target.y,
    };
    test.position(0, far);
    rejects(test.grab(1, 0), SnatchersError::NotInRange);
    test.position(0, target);
    rejects(test.grab(1, 6), SnatchersError::InvalidPedestal);
    rejects(test.grab(1, 1), SnatchersError::NotInRange);
    test.position(0, victim.pedestals[1].px);
    rejects(test.grab(1, 1), SnatchersError::EmptyPedestal);
    test.position(0, target);
    test.grab(1, 0).unwrap();
    rejects(test.grab(1, 0), SnatchersError::AlreadyCarrying);

    let victim_base = test.game.read::<Base>(test.seats[1].2);
    assert_eq!(victim_base.pedestals[0], None);
    assert_eq!(victim_base.reserved_pedestals, 1);
    let carrier = test.game.read::<PlayerState>(test.seats[0].1);
    let carry = carrier.carrying.unwrap();
    assert_eq!(
        (carry.kind, carry.from_base, carry.from_pedestal),
        (CarryKind::Stolen, 1, 0)
    );

    test.position(2, target);
    rejects(
        test.raid(
            2,
            0,
            instruction::Tag {
                carrier_base_idx: 0,
            },
        ),
        SnatchersError::NotOwner,
    );
    test.position(1, far);
    rejects(
        test.raid(
            1,
            0,
            instruction::Tag {
                carrier_base_idx: 0,
            },
        ),
        SnatchersError::NotInRange,
    );
    test.position(
        1,
        game::PointPx {
            x: target.x + game::TAG_RANGE_PX,
            y: target.y,
        },
    );
    test.update_player(1, |owner| owner.stunned_until_slot = 2);
    rejects(
        test.raid(
            1,
            0,
            instruction::Tag {
                carrier_base_idx: 0,
            },
        ),
        SnatchersError::Stunned,
    );
    test.game.svm.warp_to_slot(2);
    test.raid(
        1,
        0,
        instruction::Tag {
            carrier_base_idx: 0,
        },
    )
    .unwrap();
    let victim_base = test.game.read::<Base>(test.seats[1].2);
    assert_eq!(victim_base.pedestals[0], Some(creature));
    assert_eq!(victim_base.reserved_pedestals, 0);
    let carrier = test.game.read::<PlayerState>(test.seats[0].1);
    assert_eq!(carrier.carrying, None);
    assert_eq!(carrier.stunned_until_slot, 32);
}

#[test]
fn deposit_requires_fresh_crossing_and_stolen_deposit_reaches_commit() {
    let mut test = Gameplay::new();
    load_program(&mut test.game.svm, MAGIC_PROGRAM_ID);
    let creature = economy_creature();
    test.set_pedestal(1, 0, creature);
    test.position(0, game::BASES[1].pedestals[0].px);
    test.grab(1, 0).unwrap();
    test.position(0, game::BASES[0].spawn);
    rejects(
        test.deposit(Some(1)),
        SnatchersError::DepositCrossingRequired,
    );
    rejects(
        test.pedestal(instruction::Place { pedestal_idx: 0 }),
        SnatchersError::DepositCrossingRequired,
    );

    let door = game::BASES[0].door.line;
    let outside = game::PointPx {
        x: door.x1.midpoint(door.x2),
        y: door.y1 + 5,
    };
    let inside = game::PointPx {
        x: outside.x,
        y: door.y1 - 5,
    };
    test.position(0, outside);
    test.step(inside, 1).unwrap();
    assert_eq!(
        test.game
            .read::<PlayerState>(test.seats[0].1)
            .deposit_crossing_creature_id,
        Some(creature.id)
    );
    test.step(outside, 2).unwrap();
    assert_eq!(
        test.game
            .read::<PlayerState>(test.seats[0].1)
            .deposit_crossing_creature_id,
        None
    );
    test.step(inside, 3).unwrap();

    let base_key = test.seats[0].2;
    let mut base = test.game.read::<Base>(base_key);
    base.pedestals = [Some(creature); game::PEDESTALS_PER_BASE];
    test.game.write(base_key, &base);
    rejects(test.deposit(Some(1)), SnatchersError::NoFreePedestal);
    base.pedestals[0] = None;
    base.pedestals[1] = None;
    base.reserved_pedestals = 1;
    test.game.write(base_key, &base);
    rejects(test.deposit(None), SnatchersError::InvalidRoomAccounts);
    rejects(test.deposit(Some(2)), SnatchersError::InvalidRoomAccounts);

    assert_reached_magic_cpi(test.deposit(Some(1)));
    // The rejecting fixture must roll back the transfer and leave it retryable.
    assert_eq!(test.game.read::<Base>(base_key).pedestals[1], None);
    assert_eq!(
        test.game.read::<Base>(test.seats[1].2).reserved_pedestals,
        1
    );
    let carrier = test.game.read::<PlayerState>(test.seats[0].1);
    assert_eq!(carrier.carrying.unwrap().creature, creature);
    assert_eq!(carrier.deposit_crossing_creature_id, Some(creature.id));

    test.step(outside, 4).unwrap();
    test.drop_carry(Some(1)).unwrap();
    test.update_player(0, |player| {
        player.carrying = Some(Carried {
            creature,
            kind: CarryKind::Bought,
            from_base: 0,
            from_pedestal: u8::MAX,
        })
    });
    test.step(inside, 5).unwrap();
    test.deposit(None).unwrap();
    assert_eq!(test.game.read::<Base>(base_key).pedestals[0], None);
    assert_eq!(
        test.game.read::<Base>(base_key).pedestals[1],
        Some(creature)
    );
    let player = test.game.read::<PlayerState>(test.seats[0].1);
    assert_eq!(player.carrying, None);
    assert_eq!(player.deposit_crossing_creature_id, None);
}

#[test]
fn drop_outside_a_base_restores_stolen_creatures_and_returns_bought_ones_to_the_belt() {
    let mut test = Gameplay::new();
    let creature = economy_creature();
    test.set_pedestal(1, 0, creature);
    test.position(0, game::BASES[1].pedestals[0].px);
    rejects(test.drop_carry(None), SnatchersError::NotCarrying);
    test.grab(1, 0).unwrap();
    rejects(test.drop_carry(Some(1)), SnatchersError::NotInRange);
    let belt = game::PointPx {
        x: game::BELT_START_PX.x + 80,
        y: game::BELT_START_PX.y,
    };
    test.position(0, belt);
    test.drop_carry(Some(1)).unwrap();
    let victim = test.game.read::<Base>(test.seats[1].2);
    assert_eq!(victim.pedestals[0], Some(creature));
    assert_eq!(victim.reserved_pedestals, 0);

    let bought = Carried {
        creature,
        from_base: 0,
        from_pedestal: u8::MAX,
        kind: CarryKind::Bought,
    };
    test.update_player(0, |player| player.carrying = Some(bought));
    test.drop_carry(None).unwrap();
    let mut room = test.game.read::<Room>(test.room);
    assert_eq!(
        room.conveyor[0],
        Some(BeltItem {
            creature,
            spawn_slot: 1,
            position: 80,
            from_right: false,
        })
    );
    assert_eq!(
        test.game.read::<PlayerState>(test.seats[0].1).carrying,
        None
    );

    // Past the center, the creature heads for the farther end.
    room.conveyor[0] = None;
    test.game.write(test.room, &room);
    test.update_player(0, |player| {
        player.carrying = Some(bought);
        player.x = game::BELT_START_PX.x + 900;
        player.y = game::BELT_START_PX.y;
    });
    test.drop_carry(None).unwrap();
    room = test.game.read::<Room>(test.room);
    let dropped = room.conveyor[0].unwrap();
    assert_eq!((dropped.position, dropped.from_right), (900, true));

    let item = room.conveyor[0];
    room.conveyor.fill(item);
    test.game.write(test.room, &room);
    test.update_player(0, |player| {
        player.carrying = Some(bought);
        player.deposit_crossing_creature_id = Some(creature.id);
    });
    rejects(test.drop_carry(None), SnatchersError::BeltFull);
    assert_eq!(test.game.read::<Room>(test.room).conveyor, room.conveyor);
    let player = test.game.read::<PlayerState>(test.seats[0].1);
    assert_eq!(player.carrying, Some(bought));
    room.conveyor[3] = None;
    test.game.write(test.room, &room);
    test.game.svm.expire_blockhash();
    test.drop_carry(None).unwrap();
    assert!(test.game.read::<Room>(test.room).conveyor[3].is_some());
    let player = test.game.read::<PlayerState>(test.seats[0].1);
    assert_eq!(player.carrying, None);
    assert_eq!(player.deposit_crossing_creature_id, None);
}

#[test]
fn steals_complete_past_the_sponsored_commit_limit() {
    let mut test = Gameplay::new();
    load_noop_program(&mut test.game.svm, MAGIC_PROGRAM_ID);
    let mut creature = economy_creature();
    creature.steal_count = u8::MAX - 5;
    test.set_pedestal(1, 0, creature);
    let discriminator = CreatureStolen::DISCRIMINATOR;
    for steal in 1..=12_u8 {
        test.game.svm.expire_blockhash();
        test.position(0, game::BASES[1].pedestals[0].px);
        test.grab(1, 0).unwrap();
        test.position(0, game::BASES[0].spawn);
        test.update_player(0, |player| {
            player.deposit_crossing_creature_id = Some(creature.id);
        });
        let ix = test.deposit_ix(Some(1));
        let tx = Transaction::new_signed_with_payer(
            &[ix],
            Some(&test.players[0].pubkey()),
            &[&test.players[0]],
            test.game.svm.latest_blockhash(),
        );
        let logs = test.game.svm.send_transaction(tx).unwrap().logs;

        let committed = steal <= MAX_SPONSORED_COMMITS;
        let invoke = format!("Program {MAGIC_PROGRAM_ID} invoke [2]");
        assert_eq!(logs.contains(&invoke), committed, "steal {steal}");
        let event = logs
            .iter()
            .filter_map(|line| line.strip_prefix("Program data: "))
            .map(|data| BASE64_STANDARD.decode(data).unwrap())
            .find(|data| data.starts_with(discriminator))
            .unwrap();
        let event = CreatureStolen::try_from_slice(&event[discriminator.len()..]).unwrap();
        assert_eq!(event.committed, committed);
        assert_eq!((event.from_base, event.to_base), (1, 0));

        creature.steal_count = creature.steal_count.saturating_add(1);
        assert_eq!(event.steal_count, creature.steal_count);
        let thief_key = test.seats[0].2;
        let mut thief_base = test.game.read::<Base>(thief_key);
        let mut victim_base = test.game.read::<Base>(test.seats[1].2);
        assert_eq!(thief_base.pedestals[0], Some(creature));
        assert_eq!(victim_base.pedestals[0], None);
        assert_eq!(victim_base.reserved_pedestals, 0);
        let commits = steal.min(MAX_SPONSORED_COMMITS);
        assert_eq!(thief_base.commit_count, commits);
        assert_eq!(victim_base.commit_count, commits);
        let thief = test.game.read::<PlayerState>(test.seats[0].1);
        assert_eq!(thief.carrying, None);

        // The victim takes it back for the next steal.
        thief_base.pedestals[0] = None;
        victim_base.pedestals[0] = Some(creature);
        test.game.write(thief_key, &thief_base);
        test.game.write(test.seats[1].2, &victim_base);
    }
}

#[test]
fn a_session_key_completes_a_steal_and_wrong_seat_accounts_are_rejected() {
    let mut test = Gameplay::new();
    load_noop_program(&mut test.game.svm, MAGIC_PROGRAM_ID);
    let creature = economy_creature();
    test.set_pedestal(1, 0, creature);
    test.position(0, game::BASES[1].pedestals[0].px);
    let session = test.game.funded_player();
    let token = test.session_token(0, &session);
    let stranger = test.game.funded_player();
    // Every gameplay instruction lists the payer first and the session token after the player.
    let signed_by = |mut ix: Instruction, payer: &Keypair, token: Option<Pubkey>| {
        ix.accounts[0].pubkey = payer.pubkey();
        ix.accounts[3].pubkey = token.unwrap_or(ID);
        ix
    };

    let grab = test.raid_ix(
        0,
        1,
        instruction::Grab {
            base_idx: 1,
            pedestal_idx: 0,
        },
    );
    for (payer, token) in [
        (&stranger, None),
        (&stranger, Some(token)),
        (&session, None),
    ] {
        let ix = signed_by(grab.clone(), payer, token);
        assert!(send(&mut test.game.svm, payer, ix).is_err());
    }
    test.rejects_wrong_seat_accounts(&grab);
    let ix = signed_by(grab, &session, Some(token));
    send(&mut test.game.svm, &session, ix).unwrap();

    test.position(0, game::BASES[0].spawn);
    test.update_player(0, |player| {
        player.deposit_crossing_creature_id = Some(creature.id);
    });
    let deposit = test.deposit_ix(Some(1));
    let ix = signed_by(deposit.clone(), &stranger, None);
    rejects(
        send(&mut test.game.svm, &stranger, ix),
        SnatchersError::NotOwner,
    );
    test.rejects_wrong_seat_accounts(&deposit);
    let ix = signed_by(deposit, &session, Some(token));
    send(&mut test.game.svm, &session, ix).unwrap();
    let base = test.game.read::<Base>(test.seats[0].2);
    assert_eq!(base.pedestals[0].unwrap().id, creature.id);
}

#[test]
fn bell_restores_stolen_and_bought_carries() {
    for crank in [true, false] {
        let mut test = Gameplay::new();
        let stolen = economy_creature();
        test.set_pedestal(1, 0, stolen);
        test.position(0, game::BASES[1].pedestals[0].px);
        test.grab(1, 0).unwrap();
        let creature = CreatureRec { id: 74, ..stolen };
        let before = test.game.read::<PlayerState>(test.seats[2].1).cash;
        if !crank {
            for index in 0..game::PEDESTALS_PER_BASE {
                test.set_pedestal(
                    2,
                    index,
                    CreatureRec {
                        id: 100 + index as u64,
                        income_milli: 0,
                        ..creature
                    },
                );
            }
        }
        test.update_player(2, |player| {
            player.carrying = Some(Carried {
                creature,
                kind: CarryKind::Bought,
                from_base: 2,
                from_pedestal: u8::MAX,
            });
            player.deposit_crossing_creature_id = Some(creature.id);
        });
        let room = test.game.read::<Room>(test.room);
        test.game.svm.warp_to_slot(room.end_slot);
        let ix = if crank {
            crank_tick(test.room, &test.seats)
        } else {
            let mut ix = build(
                accounts::EndRound {
                    payer: test.players[0].pubkey(),
                    room: test.room,
                },
                instruction::EndRound {},
            );
            ix.accounts.extend(seat_metas(&test.seats));
            ix
        };
        test.send(0, ix).unwrap();
        assert_eq!(test.game.read::<Room>(test.room).state, RoomState::Settling);
        let victim = test.game.read::<Base>(test.seats[1].2);
        assert_eq!(victim.reserved_pedestals, 0);
        assert_eq!(victim.pedestals[0], Some(stolen));
        assert_eq!(
            test.game.read::<PlayerState>(test.seats[0].1).carrying,
            None
        );
        let buyer = test.game.read::<PlayerState>(test.seats[2].1);
        let base = test.game.read::<Base>(test.seats[2].2);
        if crank {
            assert_eq!(base.pedestals[0], Some(creature));
            assert_eq!(buyer.cash, before);
        } else {
            assert_eq!(base.pedestals[0].unwrap().id, 100);
            assert_eq!(
                buyer.cash,
                before
                    + game::calc_creature_bank_value_milli(
                        creature.species,
                        creature.rarity,
                        creature.mutation
                    )
            );
        }
        assert_eq!(buyer.carrying, None);
        assert_eq!(buyer.deposit_crossing_creature_id, None);
    }
}

#[test]
fn full_room_accrues_exact_income_despite_tick_jitter_and_rings_the_bell() {
    let mut game = Game::new();
    let keeper = game.funded_player();
    let ms_per_slot = 17;
    let (room, seats) = running_round(&mut game, ms_per_slot);
    let (manual_room, manual_seats) = running_round(&mut game, ms_per_slot);
    let started = game.read::<Room>(room);
    assert_eq!(
        started.end_slot - started.start_slot,
        game::ms_to_slots(game::ROUND_DURATION_MS, u64::from(ms_per_slot))
    );

    for &(index, _, base) in seats.iter().chain(&manual_seats) {
        let mut state = game.read::<Base>(base);
        for (pedestal, creature) in state.pedestals.iter_mut().enumerate() {
            *creature = Some(CreatureRec {
                id: u64::from(index) * 10 + pedestal as u64,
                species: 0,
                rarity: 0,
                mutation: 0,
                price: 20,
                income_milli: 601 + u32::from(index) + pedestal as u32,
                original_buyer: state.owner,
                steal_count: 0,
            });
        }
        state.lock_until_slot = started.start_slot + 60;
        state.lock_ready_slot = started.start_slot + 100;
        state.insured_until_slot = [started.start_slot + 150; game::PEDESTALS_PER_BASE];
        game.write(base, &state);
    }

    let tick = crank_tick(room, &seats);
    let mut misordered = tick.clone();
    misordered.accounts.swap(1, 2);
    game.svm.warp_to_slot(started.start_slot + 1);
    rejects(
        send(&mut game.svm, &keeper, misordered),
        SnatchersError::InvalidRoomAccounts,
    );

    let interval = game::ms_to_slots(game::CRANK_INTERVAL_MS, u64::from(ms_per_slot));
    let mut slot = started.start_slot;
    let mut peak_cu = 0;
    for step in (0..).map(|i| interval + i % 7 - 3) {
        slot += step;
        if slot >= started.end_slot {
            break;
        }
        game.svm.warp_to_slot(slot);
        peak_cu = peak_cu.max(send_measured(&mut game.svm, &keeper, tick.clone()).unwrap());
    }
    assert_eq!(game.read::<Room>(room).state, RoomState::Running);

    game.svm.warp_to_slot(started.end_slot);
    peak_cu = peak_cu.max(send_measured(&mut game.svm, &keeper, tick.clone()).unwrap());
    assert_eq!(game.read::<Room>(room).state, RoomState::Settling);
    assert_eq!(game.read::<Room>(room).last_income_slot, started.end_slot);
    assert!(peak_cu < 200_000, "full tick used {peak_cu} CU");
    println!("Full-room tick peak: {peak_cu} CU");

    // A delayed end_round without earlier ticks settles to the same deadline and totals.
    game.svm.warp_to_slot(started.end_slot + 50);
    let mut end = build(
        accounts::EndRound {
            payer: keeper.pubkey(),
            room: manual_room,
        },
        instruction::EndRound {},
    );
    end.accounts.extend(seat_metas(&manual_seats));
    send(&mut game.svm, &keeper, end).unwrap();
    send(&mut game.svm, &keeper, tick).unwrap();

    let duration_ms = (started.end_slot - started.start_slot) * u64::from(ms_per_slot);
    for (&(index, player, base), &(_, manual_player, manual_base)) in
        seats.iter().zip(&manual_seats)
    {
        let rate: u64 = (0..game::PEDESTALS_PER_BASE)
            .map(|pedestal| 601 + u64::from(index) + pedestal as u64)
            .sum();
        let expected = game::STARTING_CASH_MILLI + rate * duration_ms / 1000;
        assert_eq!(game.read::<PlayerState>(player).cash, expected);
        assert_eq!(game.read::<PlayerState>(manual_player).cash, expected);
        for key in [base, manual_base] {
            let state = game.read::<Base>(key);
            assert_eq!(state.lock_until_slot, 0);
            assert_eq!(state.lock_ready_slot, started.start_slot + 100);
            assert_eq!(state.insured_until_slot, [0; game::PEDESTALS_PER_BASE]);
        }
    }
    assert_eq!(game.read::<Room>(manual_room).state, RoomState::Settling);
    assert_eq!(
        game.read::<Room>(manual_room).last_income_slot,
        started.end_slot
    );
    assert_eq!(
        game.read::<Room>(manual_room).income_remainders,
        game.read::<Room>(room).income_remainders
    );
}

#[test]
fn conveyor_waits_for_a_scoped_vrf_callback_and_repeated_ticks_are_no_ops() {
    const IDENTITY: Pubkey = Pubkey::new_from_array(scoped_vrf_identity_const(&ID).0);

    let mut game = Game::new();
    let keeper = game.funded_player();
    let (room, seats) = running_round(&mut game, 10);
    let tick = crank_tick(room, &seats);
    let due = game.read::<Room>(room).next_spawn_slot;
    game.svm.warp_to_slot(due);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    let stalled = game.read::<Room>(room);
    assert!(stalled.conveyor.iter().all(Option::is_none));
    assert_eq!(stalled.next_spawn_slot, due);
    assert_eq!(stalled.next_creature_seq, 0);

    let callback = |identity, randomness| {
        build(
            accounts::VrfCallback {
                vrf_program_identity: identity,
                room,
            },
            instruction::VrfCallback { randomness },
        )
    };
    let wrong_signer =
        send(&mut game.svm, &keeper, callback(keeper.pubkey(), [0; 32])).unwrap_err();
    assert_eq!(
        wrong_signer.err,
        TransactionError::InstructionError(
            0,
            InstructionError::Custom(ErrorCode::ConstraintAddress.into())
        )
    );

    let mut unsigned_callback = callback(IDENTITY, [0; 32]);
    unsigned_callback.accounts[0].is_signer = false;
    let unsigned = send(&mut game.svm, &keeper, unsigned_callback).unwrap_err();
    assert_eq!(
        unsigned.err,
        TransactionError::InstructionError(
            0,
            InstructionError::Custom(ErrorCode::AccountNotSigner.into())
        )
    );

    // Model a queued request and let LiteSVM represent the VRF program's PDA signature.
    let mut requested = stalled;
    requested.vrf_request_pending = true;
    game.write(room, &requested);
    game.svm = std::mem::take(&mut game.svm).with_sigverify(false);
    let fulfill = |game: &mut Game, randomness| {
        let mut tx =
            Transaction::new_with_payer(&[callback(IDENTITY, randomness)], Some(&keeper.pubkey()));
        tx.message.recent_blockhash = game.svm.latest_blockhash();
        game.svm.send_transaction(tx).unwrap();
    };
    fulfill(&mut game, [0; 32]);
    let roll = game.read::<Room>(room).pending_roll.unwrap();
    assert_eq!((roll.species, roll.rarity, roll.mutation), (0, 0, 0));
    assert!(!game.read::<Room>(room).vrf_request_pending);
    fulfill(&mut game, [243; 32]);
    assert_eq!(game.read::<Room>(room).pending_roll, Some(roll));

    let spawn_slot = due + 7;
    game.svm.warp_to_slot(spawn_slot);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    let spawned = game.read::<Room>(room);
    assert!(spawned.pending_roll.is_none());
    assert_eq!(spawned.next_creature_seq, 1);
    assert_eq!(
        spawned.next_spawn_slot,
        spawn_slot + game::ms_to_slots(game::CONVEYOR_SPAWN_INTERVAL_MS, 10)
    );
    let spawned_item = spawned.conveyor[0].unwrap();
    assert_eq!(spawned_item.spawn_slot, spawn_slot);
    assert_eq!(spawned_item.creature.id, spawned.id << 32);
    assert_eq!(spawned_item.position, game::BELT_LENGTH_PX / 2);
    assert!(!spawned_item.from_right);
    assert_eq!(spawned_item.creature.price, game::calc_creature_price(0, 0));
    assert_eq!(
        spawned_item.creature.income_milli,
        game::calc_creature_income_milli_per_sec(0, 0, 0)
    );

    let keys: Vec<_> = tick.accounts.iter().map(|meta| meta.pubkey).collect();
    let snapshot = |game: &Game| -> Vec<_> {
        keys.iter()
            .map(|key| game.svm.get_account(key).unwrap().data)
            .collect()
    };
    let before = snapshot(&game);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    assert_eq!(snapshot(&game), before);

    // The center is half a ride from either end. A second creature leaves on the other side.
    let half_ride = game::ms_to_slots(game::CONVEYOR_RIDE_DURATION_MS, 10) / 2;
    let mut requested = spawned;
    requested.vrf_request_pending = true;
    game.write(room, &requested);
    fulfill(&mut game, [0; 32]);
    let second_slot = requested.next_spawn_slot;
    game.svm.warp_to_slot(second_slot);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    let second = game.read::<Room>(room).conveyor[1].unwrap();
    assert_eq!(second.position, game::BELT_LENGTH_PX / 2);
    assert!(second.from_right);

    game.svm.warp_to_slot(spawn_slot + half_ride - 1);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    assert!(game.read::<Room>(room).conveyor[0].is_some());
    game.svm.warp_to_slot(spawn_slot + half_ride);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    assert!(game.read::<Room>(room).conveyor[0].is_none());
    game.svm.warp_to_slot(second_slot + half_ride);
    send(&mut game.svm, &keeper, tick.clone()).unwrap();
    assert!(game.read::<Room>(room).conveyor[1].is_some());
    // The offset rounds down, so the pixel below the start of the belt needs 2 more slots.
    game.svm.warp_to_slot(second_slot + half_ride + 2);
    send(&mut game.svm, &keeper, tick).unwrap();
    assert!(game.read::<Room>(room).conveyor.iter().all(Option::is_none));
}

#[test]
fn the_bell_rings_when_the_hydra_crank_is_already_gone() {
    let mut test = Gameplay::new();
    load_program(&mut test.game.svm, MAGIC_PROGRAM_ID);
    let hydra_program = Pubkey::new_from_array(hydra_api::ephemeral::ID.to_bytes());
    load_program(&mut test.game.svm, hydra_program);
    let mut room = test.game.read::<Room>(test.room);
    room.crank_scheduled = true;
    test.game.write(test.room, &room);
    let (crank, _) =
        Pubkey::find_program_address(&[b"crank", test.room.as_ref(), &[0; 32]], &hydra_program);
    let mut ix = crank_tick(test.room, &test.seats);
    ix.accounts.extend([
        AccountMeta::new(crank, false),
        AccountMeta::new(MAGIC_ACCOUNT_VAULT_ID, false),
        AccountMeta::new_readonly(MAGIC_PROGRAM_ID, false),
        AccountMeta::new_readonly(hydra_program, false),
    ]);
    test.game.svm.warp_to_slot(room.end_slot);
    test.send(0, ix).unwrap();
    let room = test.game.read::<Room>(test.room);
    assert_eq!(room.state, RoomState::Settling);
    assert!(!room.crank_scheduled);
}

#[test]
fn lock_door_runs_from_anywhere_and_recharges_after_it_ends() {
    let mut test = Gameplay::new();
    let ms_per_slot = game::LOCAL_MS_PER_SLOT;
    let lock = game::ms_to_slots(game::DOOR_LOCK_DURATION_MS, ms_per_slot);
    let recharge = game::ms_to_slots(game::DOOR_LOCK_RECHARGE_MS, ms_per_slot);
    let ix = |payer: Pubkey, test: &Gameplay, seat: usize| {
        build(
            accounts::LockDoor {
                payer,
                room: test.room,
                player: test.seats[seat].1,
                session_token: None,
                base: test.seats[seat].2,
            },
            instruction::LockDoor {},
        )
    };
    let stranger = ix(test.players[1].pubkey(), &test, 0);
    rejects(test.send(1, stranger), SnatchersError::NotOwner);

    test.position(0, game::BELT_START_PX);
    let own = ix(test.players[0].pubkey(), &test, 0);
    test.send(0, own.clone()).unwrap();
    let base = test.game.read::<Base>(test.seats[0].2);
    assert_eq!(base.lock_until_slot, 1 + lock);
    assert_eq!(base.lock_ready_slot, 1 + lock + recharge);
    test.game.svm.warp_to_slot(lock + recharge);
    rejects(test.send(0, own.clone()), SnatchersError::LockRecharging);
    test.game.svm.warp_to_slot(1 + lock + recharge);
    test.send(0, own.clone()).unwrap();

    let end_slot = test.game.read::<Room>(test.room).end_slot;
    test.game.svm.warp_to_slot(end_slot);
    rejects(test.send(0, own), SnatchersError::RoundNotRunning);
}

#[test]
fn insurance_covers_one_occupied_pedestal_from_inside_the_base() {
    let mut test = Gameplay::new();
    let insure = |test: &mut Gameplay, pedestal_idx| {
        let ix = build(
            accounts::OwnPedestal {
                payer: test.players[0].pubkey(),
                room: test.room,
                player: test.seats[0].1,
                session_token: None,
                base: test.seats[0].2,
            },
            instruction::BuyInsurance { pedestal_idx },
        );
        test.send(0, ix)
    };
    rejects(insure(&mut test, 1), SnatchersError::EmptyPedestal);
    test.set_pedestal(0, 1, economy_creature());
    test.position(0, game::BELT_START_PX);
    rejects(insure(&mut test, 1), SnatchersError::NotInRange);
    test.position(0, game::BASES[0].spawn);
    let before = test.game.read::<PlayerState>(test.seats[0].1).cash;
    insure(&mut test, 1).unwrap();
    let covered = 1 + game::ms_to_slots(game::INSURANCE_DURATION_MS, game::LOCAL_MS_PER_SLOT);
    let mut expected = [0; game::PEDESTALS_PER_BASE];
    expected[1] = covered;
    assert_eq!(
        test.game.read::<Base>(test.seats[0].2).insured_until_slot,
        expected
    );
    assert_eq!(
        test.game.read::<PlayerState>(test.seats[0].1).cash,
        before - game::INSURANCE_COST_MILLI
    );

    test.update_player(0, |player| player.cash = game::INSURANCE_COST_MILLI - 1);
    rejects(insure(&mut test, 1), SnatchersError::InsufficientCash);
}

struct CashOutTest {
    test: Gameplay,
    collection: Pubkey,
}

impl CashOutTest {
    fn new() -> Self {
        let mut test = Gameplay::new();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../snatchers-market/tests/fixtures/mpl_core.so");
        test.game
            .svm
            .add_program_from_file(mpl_core::ID, fixture)
            .unwrap();
        Self {
            test,
            collection: pda(&[COLLECTION_SEED]),
        }
    }

    fn set_collection(&mut self, admin: &Keypair, uri: &str) -> TxResult {
        let ix = build(
            accounts::SetCollection {
                admin: admin.pubkey(),
                config: self.test.game.config,
                collection: self.collection,
                collection_authority: pda(&[COLLECTION_AUTHORITY_SEED]),
                mpl_core_program: mpl_core::ID,
                system_program: system_program::ID,
            },
            instruction::SetCollection {
                uri: uri.to_string(),
            },
        );
        send(&mut self.test.game.svm, admin, ix)
    }

    fn cash_out_ix(&self, creature_id: u64, recipient: Pubkey) -> Instruction {
        let owner = self.test.players[0].pubkey();
        build(
            accounts::CashOut {
                payer: owner,
                owner,
                recipient,
                room: self.test.room,
                base: self.test.seats[0].2,
                config: self.test.game.config,
                collection: self.collection,
                collection_authority: pda(&[COLLECTION_AUTHORITY_SEED]),
                asset: pda(&[CREATURE_ASSET_SEED, &creature_id.to_le_bytes()]),
                mpl_core_program: mpl_core::ID,
                system_program: system_program::ID,
            },
            instruction::CashOut { pedestal_idx: 2 },
        )
    }
}

#[test]
fn only_the_admin_sets_the_collection_and_its_metadata() {
    let mut nft = CashOutTest::new();
    let admin = nft.test.game.admin.insecure_clone();
    let stranger = nft.test.game.funded_player();
    let uri = "https://snatchers.example/nft/collection.json";
    rejects(nft.set_collection(&stranger, uri), SnatchersError::NotOwner);
    for invalid in [
        "http://snatchers.example/collection.json",
        "https://snatchers.example/other.json",
    ] {
        rejects(
            nft.set_collection(&admin, invalid),
            SnatchersError::InvalidCollection,
        );
    }
    let moved = "https://cdn.example/collection.json";
    for uri in [uri, moved] {
        nft.set_collection(&admin, uri).unwrap();
        let account = nft.test.game.svm.get_account(&nft.collection).unwrap();
        let collection = BaseCollectionV1::from_bytes(&account.data).unwrap();
        assert_eq!(collection.uri, uri);
        assert_eq!(
            collection.update_authority,
            pda(&[COLLECTION_AUTHORITY_SEED])
        );
    }
    let config = nft.test.game.read::<Config>(nft.test.game.config);
    assert_eq!(config.core_collection, nft.collection);
}

/// Anyone can send lamports to the asset address, which follows from the public creature id.
#[test]
fn lamports_sent_to_the_asset_address_do_not_block_cash_out() {
    let mut nft = CashOutTest::new();
    let admin = nft.test.game.admin.insecure_clone();
    let creature = economy_creature();
    nft.test.set_pedestal(0, 2, creature);
    let mut room = nft.test.game.read::<Room>(nft.test.room);
    room.state = RoomState::Ended;
    nft.test.game.write(nft.test.room, &room);
    nft.set_collection(&admin, "https://snatchers.example/nft/collection.json")
        .unwrap();

    let owner = nft.test.players[0].insecure_clone();
    let ix = nft.cash_out_ix(creature.id, owner.pubkey());
    let asset = ix.accounts[8].pubkey;
    nft.test.game.svm.airdrop(&asset, 1_000_000).unwrap();
    send(&mut nft.test.game.svm, &owner, ix).unwrap();
    let account = nft.test.game.svm.get_account(&asset).unwrap();
    assert_eq!(account.owner, mpl_core::ID);
    let minted = Asset::from_bytes(&account.data).unwrap();
    assert_eq!(minted.base.owner, owner.pubkey());
}

#[test]
fn cash_out_mints_one_nft_per_creature_after_the_round() {
    let mut nft = CashOutTest::new();
    let admin = nft.test.game.admin.insecure_clone();
    let creature = CreatureRec {
        original_buyer: Pubkey::new_unique(),
        steal_count: 3,
        ..economy_creature()
    };
    nft.test.set_pedestal(0, 2, creature);
    let owner = nft.test.players[0].insecure_clone();
    let recipient = Pubkey::new_unique();
    let ix = nft.cash_out_ix(creature.id, recipient);

    rejects(
        send(&mut nft.test.game.svm, &owner, ix.clone()),
        SnatchersError::RoundNotEnded,
    );
    let mut room = nft.test.game.read::<Room>(nft.test.room);
    room.state = RoomState::Ended;
    nft.test.game.write(nft.test.room, &room);
    nft.test.game.svm.expire_blockhash();
    rejects(
        send(&mut nft.test.game.svm, &owner, ix.clone()),
        SnatchersError::InvalidCollection,
    );
    nft.set_collection(&admin, "https://snatchers.example/nft/collection.json")
        .unwrap();

    let stranger = nft.test.game.funded_player();
    let mut stolen = ix.clone();
    stolen.accounts[0].pubkey = stranger.pubkey();
    stolen.accounts[1].pubkey = stranger.pubkey();
    rejects(
        send(&mut nft.test.game.svm, &stranger, stolen),
        SnatchersError::NotOwner,
    );
    let wrong_asset = nft.cash_out_ix(creature.id + 1, recipient);
    rejects(
        send(&mut nft.test.game.svm, &owner, wrong_asset),
        SnatchersError::InvalidRoomAccounts,
    );

    nft.test.game.svm.expire_blockhash();
    send(&mut nft.test.game.svm, &owner, ix.clone()).unwrap();
    let account = nft
        .test
        .game
        .svm
        .get_account(&ix.accounts[8].pubkey)
        .unwrap();
    assert_eq!(account.owner, mpl_core::ID);
    let asset = Asset::from_bytes(&account.data).unwrap();
    assert_eq!(asset.base.owner, recipient);
    assert_eq!(
        asset.base.update_authority,
        UpdateAuthority::Collection(nft.collection)
    );
    assert_eq!(asset.base.name, "Gold Toastrat #73");
    assert_eq!(
        asset.base.uri,
        "https://snatchers.example/nft/creatures/73.json"
    );
    let traits = asset.plugin_list.attributes.unwrap().attributes;
    let value = |key: &str| {
        &traits
            .attribute_list
            .iter()
            .find(|attribute| attribute.key == key)
            .unwrap()
            .value
    };
    assert_eq!(value("Species"), "Toastrat");
    assert_eq!(value("Rarity"), "Rare");
    assert_eq!(value("Mutation"), "Gold");
    assert_eq!(value("Creature ID"), "73");
    assert_eq!(value("Room ID"), &room.id.to_string());
    assert_eq!(value("Times Stolen"), "3");
    assert_eq!(
        value("Original Buyer"),
        &creature.original_buyer.to_string()
    );

    let base = nft.test.game.read::<Base>(nft.test.seats[0].2);
    assert_eq!(base.pedestals[2], None);
    nft.test.game.svm.expire_blockhash();
    rejects(
        send(&mut nft.test.game.svm, &owner, ix),
        SnatchersError::EmptyPedestal,
    );
}
