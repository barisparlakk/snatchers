use anchor_lang::prelude::*;

// These codes are part of the client contract. Append new variants at the end.
#[error_code]
pub enum SnatchersError {
    #[msg("Movement exceeds the step or rolling speed limit")]
    TooFast,
    #[msg("Movement crosses a wall or leaves the arena")]
    InWall,
    #[msg("The rival base door is locked")]
    DoorLocked,
    #[msg("The target is out of range")]
    NotInRange,
    #[msg("The player is already carrying a creature")]
    AlreadyCarrying,
    #[msg("The signer is not the authorized owner")]
    NotOwner,
    #[msg("The player is stunned")]
    Stunned,
    #[msg("There is no free pedestal")]
    NoFreePedestal,
    #[msg("The player has insufficient cash")]
    InsufficientCash,
    #[msg("Room capacity is outside the supported range")]
    InvalidCapacity,
    #[msg("Milliseconds per slot must be positive")]
    InvalidSlotDuration,
    #[msg("The room is not in the lobby")]
    NotInLobby,
    #[msg("The room is full")]
    RoomFull,
    #[msg("The base index is outside the arena")]
    InvalidBase,
    #[msg("The base is already occupied")]
    BaseOccupied,
    #[msg("The player has already joined this room")]
    AlreadyJoined,
    #[msg("An account counter reached its maximum")]
    CounterOverflow,
    #[msg("Delegate every occupied player and base before delegating the room")]
    IncompleteDelegation,
    #[msg("The selected base has no player")]
    EmptySeat,
    #[msg("The validator must match the room's selected validator")]
    InvalidValidator,
    #[msg("Too few players have joined the room")]
    NotEnoughPlayers,
    #[msg("The round is not running")]
    RoundNotRunning,
    #[msg("The round has not reached its end slot")]
    RoundStillRunning,
    #[msg("Supply the expected room, player or base accounts")]
    InvalidRoomAccounts,
    #[msg("Movement sequence is older than or equal to the last accepted sequence")]
    StaleMove,
    #[msg("Milliseconds per slot must be between 5 and 100 inclusive")]
    SlotDurationOutOfRange,
    #[msg("The lobby delegation deadline has passed")]
    LobbyDelegationExpired,
    #[msg("The room is not a sealed lobby past its delegation deadline")]
    LobbyAbortNotReady,
    #[msg("The round is not settling")]
    RoundNotSettling,
    #[msg("The batch must contain at most two delegated seat accounts or the room alone")]
    InvalidSettlementBatch,
    #[msg("The room and all delegated seat accounts must be back on the base layer")]
    SettlementPending,
    #[msg("Bots are not enabled for this room")]
    BotsDisabled,
    #[msg("The bot authority pubkey is invalid")]
    InvalidBotAuthority,
    #[msg("The room already has a Hydra crank")]
    CrankAlreadyScheduled,
    #[msg("The selected conveyor slot has no active creature")]
    EmptyBeltSlot,
    #[msg("The player is not carrying a creature")]
    NotCarrying,
    #[msg("The pedestal index is outside the base")]
    InvalidPedestal,
    #[msg("The selected pedestal has no creature")]
    EmptyPedestal,
    #[msg("Cross your own door inward while carrying this creature")]
    DepositCrossingRequired,
    #[msg("The door lock is still active or recharging")]
    LockRecharging,
    #[msg("The room's slot duration does not match the selected validator")]
    SlotDurationMismatch,
    #[msg("The conveyor has no free slot for the dropped creature")]
    BeltFull,
    #[msg("The round has not ended and returned to L1 yet")]
    RoundNotEnded,
    #[msg("The creature collection or its metadata URI is invalid")]
    InvalidCollection,
}
