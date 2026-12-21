pub mod create_room;
pub mod init_config;
pub mod join_room;

pub use create_room::CreateRoom;
pub use init_config::InitConfig;
pub use join_room::JoinRoom;

pub(crate) use create_room::__client_accounts_create_room;
pub(crate) use init_config::__client_accounts_init_config;
pub(crate) use join_room::__client_accounts_join_room;

#[cfg(feature = "cpi")]
pub(crate) use create_room::__cpi_client_accounts_create_room;
#[cfg(feature = "cpi")]
pub(crate) use init_config::__cpi_client_accounts_init_config;
#[cfg(feature = "cpi")]
pub(crate) use join_room::__cpi_client_accounts_join_room;

pub mod delegate;
pub use delegate::DelegateBase;
pub use delegate::DelegatePlayer;
pub use delegate::DelegateRoom;
pub(crate) use delegate::__client_accounts_delegate_base;
pub(crate) use delegate::__client_accounts_delegate_player;
pub(crate) use delegate::__client_accounts_delegate_room;
#[cfg(feature = "cpi")]
pub(crate) use delegate::__cpi_client_accounts_delegate_base;
#[cfg(feature = "cpi")]
pub(crate) use delegate::__cpi_client_accounts_delegate_player;
#[cfg(feature = "cpi")]
pub(crate) use delegate::__cpi_client_accounts_delegate_room;

pub mod start_round;
pub use start_round::StartRound;
pub(crate) use start_round::__client_accounts_start_round;
#[cfg(feature = "cpi")]
pub(crate) use start_round::__cpi_client_accounts_start_round;

pub mod end_round;
pub use end_round::{EndRound, FinalizeRoom, ReleaseRoomAccounts};
pub(crate) use end_round::{
    __client_accounts_end_round, __client_accounts_finalize_room,
    __client_accounts_release_room_accounts,
};
#[cfg(feature = "cpi")]
pub(crate) use end_round::{
    __cpi_client_accounts_end_round, __cpi_client_accounts_finalize_room,
    __cpi_client_accounts_release_room_accounts,
};

pub mod move_player;
pub use move_player::MovePlayer;
pub(crate) use move_player::__client_accounts_move_player;
#[cfg(feature = "cpi")]
pub(crate) use move_player::__cpi_client_accounts_move_player;

pub mod assign_bot;
pub use assign_bot::{AddBotAuthority, AssignBot, RemoveBotAuthority};
pub(crate) use assign_bot::{
    __client_accounts_add_bot_authority, __client_accounts_assign_bot,
    __client_accounts_remove_bot_authority,
};
#[cfg(feature = "cpi")]
pub(crate) use assign_bot::{
    __cpi_client_accounts_add_bot_authority, __cpi_client_accounts_assign_bot,
    __cpi_client_accounts_remove_bot_authority,
};

pub mod crank_tick;
pub use crank_tick::{CrankTick, ScheduleCrank};
pub(crate) use crank_tick::{__client_accounts_crank_tick, __client_accounts_schedule_crank};
#[cfg(feature = "cpi")]
pub(crate) use crank_tick::{
    __cpi_client_accounts_crank_tick, __cpi_client_accounts_schedule_crank,
};

pub mod vrf;
pub use vrf::VrfCallback;
pub(crate) use vrf::__client_accounts_vrf_callback;
#[cfg(feature = "cpi")]
pub(crate) use vrf::__cpi_client_accounts_vrf_callback;

pub mod buy;
pub mod buy_insurance;
pub mod lock_door;
pub mod place;
pub mod sell_to_bank;
pub use {buy::Buy, lock_door::LockDoor, place::OwnPedestal};
pub(crate) use {
    buy::__client_accounts_buy, lock_door::__client_accounts_lock_door,
    place::__client_accounts_own_pedestal,
};
#[cfg(feature = "cpi")]
pub(crate) use {
    buy::__cpi_client_accounts_buy, lock_door::__cpi_client_accounts_lock_door,
    place::__cpi_client_accounts_own_pedestal,
};

pub mod deposit;
pub mod drop;
pub mod raid;
pub use {deposit::Deposit, drop::DropCreature, raid::Raid};
pub(crate) use {
    deposit::__client_accounts_deposit, drop::__client_accounts_drop_creature,
    raid::__client_accounts_raid,
};
#[cfg(feature = "cpi")]
pub(crate) use {
    deposit::__cpi_client_accounts_deposit, drop::__cpi_client_accounts_drop_creature,
    raid::__cpi_client_accounts_raid,
};

pub mod cash_out;
pub use cash_out::{CashOut, SetCollection};
pub(crate) use cash_out::{__client_accounts_cash_out, __client_accounts_set_collection};
#[cfg(feature = "cpi")]
pub(crate) use cash_out::{__cpi_client_accounts_cash_out, __cpi_client_accounts_set_collection};
