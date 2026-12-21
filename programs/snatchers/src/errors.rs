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
}
