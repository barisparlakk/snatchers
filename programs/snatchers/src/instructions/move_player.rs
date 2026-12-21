use anchor_lang::prelude::*;
use session_keys::{Session, SessionTokenV2, SessionV2};

use crate::{
    constants::{
        is_wall_px, is_wall_tile, ms_to_slots, BaseDef, PointPx, BASES, BASE_SPEED_PX_PER_SEC,
        CARRYING_SPEED_PX_PER_SEC, CARRYING_SPEED_RATIO_BPS, MAX_STEP_PX, TILE_SIZE_PX,
    },
    errors::SnatchersError,
    state::PlayerState,
    state::{Base, MoveSample, Room, RoomState, BASE_SEED, PLAYER_SEED, ROOM_SEED},
};

// Movement limits from docs/spikes/S-SP1.md §5, derived from the generated game config the
// same way as apps/web/game/physics/constants.ts so client prediction and the chain agree.
pub const MAX_MOVES_PER_WINDOW: usize = 12;
const MOVE_WINDOW_MS: u64 = 1_000;
/// `ceil(MAX_STEP_PX × carrying speed ratio)`.
pub const MAX_CARRY_STEP_PX: u16 =
    ((MAX_STEP_PX as u32 * CARRYING_SPEED_RATIO_BPS as u32).div_ceil(10_000)) as u16;
/// `round(speed × 1.2)` over the 1 s rolling window.
pub const BASE_DISTANCE_BUDGET_PX: u16 = rolling_distance_budget(BASE_SPEED_PX_PER_SEC);
pub const CARRY_DISTANCE_BUDGET_PX: u16 = rolling_distance_budget(CARRYING_SPEED_PX_PER_SEC);

const fn rolling_distance_budget(speed_px_per_sec: u16) -> u16 {
    ((speed_px_per_sec as u32 * 12 + 5) / 10) as u16
}

#[derive(Accounts, Session)]
pub struct MovePlayer<'info> {
    pub payer: Signer<'info>,
    #[account(seeds = [ROOM_SEED, &room.id.to_le_bytes()], bump)]
    pub room: Box<Account<'info, Room>>,
    #[account(
        mut,
        seeds = [PLAYER_SEED, room.key().as_ref(), player.authority.as_ref()],
        bump,
        has_one = room @ SnatchersError::InvalidRoomAccounts
    )]
    pub player: Box<Account<'info, PlayerState>>,
    #[session(signer = payer, authority = player.authority.key())]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
    /// Required when entering an occupied rival base.
    pub rival_base: Option<Box<Account<'info, Base>>>,
}

pub fn handle(ctx: Context<MovePlayer>, x: u16, y: u16, client_sequence: u64) -> Result<()> {
    let accounts = ctx.accounts;
    if accounts.payer.key() != accounts.player.authority {
        let valid = accounts.is_valid().map_err(|_| SnatchersError::NotOwner)?;
        require!(valid, SnatchersError::NotOwner);
    }
    let room = &accounts.room;
    let player = &mut accounts.player;
    let now = active_slot(room, player)?;
    require!(
        client_sequence > player.last_move_sequence,
        SnatchersError::StaleMove
    );

    let from = PointPx {
        x: player.x,
        y: player.y,
    };
    let to = PointPx { x, y };
    require!(!is_wall_px(to.x, to.y), SnatchersError::InWall);
    let distance_squared = squared_distance(from, to);
    let (max_step, budget) = if player.carrying.is_some() {
        (MAX_CARRY_STEP_PX, CARRY_DISTANCE_BUDGET_PX)
    } else {
        (MAX_STEP_PX, BASE_DISTANCE_BUDGET_PX)
    };
    require!(
        distance_squared <= u64::from(max_step).pow(2),
        SnatchersError::TooFast
    );
    require!(
        !crosses_wall(from, to, distance_squared),
        SnatchersError::InWall
    );
    validate_base_entry(
        room,
        player.base_idx,
        accounts.rival_base.as_deref(),
        from,
        to,
        now,
    )?;

    let distance_px = distance_squared.isqrt() as u16;
    let window_slots = ms_to_slots(MOVE_WINDOW_MS, u64::from(room.ms_per_slot));
    record_move(player, now, window_slots, distance_px, budget)?;
    let own_base = &BASES[usize::from(player.base_idx)];
    if let Some(carry) = player.carrying.filter(|_| inside_base(to, own_base)) {
        if !inside_base(from, own_base) && crosses_door_inward(from, to, own_base) {
            player.deposit_crossing_creature_id = Some(carry.creature.id);
        }
    } else {
        player.deposit_crossing_creature_id = None;
    }
    player.x = x;
    player.y = y;
    player.last_move_slot = now;
    player.last_move_sequence = client_sequence;
    Ok(())
}

fn record_move(
    player: &mut PlayerState,
    now: u64,
    window_slots: u64,
    distance_px: u16,
    budget: u16,
) -> Result<()> {
    let count = usize::from(player.moves_in_window);
    let history = &mut player.move_history;
    let first_active =
        history[..count].partition_point(|sample| now.saturating_sub(sample.slot) >= window_slots);
    let active = &history[first_active..count];
    require!(active.len() < MAX_MOVES_PER_WINDOW, SnatchersError::TooFast);
    let total = active
        .iter()
        .fold(distance_px, |sum, sample| sum + sample.distance_px);
    require!(total <= budget, SnatchersError::TooFast);

    let next = active.len();
    history.copy_within(first_active..count, 0);
    history[next] = MoveSample {
        slot: now,
        distance_px,
    };
    player.moves_in_window = (next + 1) as u8;
    Ok(())
}

pub(super) fn running_slot(room: &Room) -> Result<u64> {
    let now = Clock::get()?.slot;
    require!(
        room.state == RoomState::Running && now < room.end_slot,
        SnatchersError::RoundNotRunning
    );
    Ok(now)
}

pub(super) fn active_slot(room: &Room, player: &PlayerState) -> Result<u64> {
    let now = running_slot(room)?;
    require!(now >= player.stunned_until_slot, SnatchersError::Stunned);
    Ok(now)
}

pub(super) fn squared_distance(from: PointPx, to: PointPx) -> u64 {
    let dx = u64::from(from.x.abs_diff(to.x));
    let dy = u64::from(from.y.abs_diff(to.y));
    dx * dx + dy * dy
}

fn crosses_wall(from: PointPx, to: PointPx, distance_squared: u64) -> bool {
    let tile = TILE_SIZE_PX;
    if distance_squared > u64::from(tile).pow(2) {
        let midpoint_x = from.x.midpoint(to.x);
        let midpoint_y = from.y.midpoint(to.y);
        return is_wall_px(midpoint_x, midpoint_y);
    }

    let (from_x, from_y) = (from.x / tile, from.y / tile);
    let (to_x, to_y) = (to.x / tile, to.y / tile);
    if from_x == to_x || from_y == to_y {
        return false;
    }

    // At most one boundary on each axis. Check the tile entered first when crossing
    // diagonally, including both adjacent tiles if the segment hits the corner.
    let x_boundary = from_x.max(to_x) * tile;
    let y_boundary = from_y.max(to_y) * tile;
    let x_crossing = u32::from(from.x.abs_diff(x_boundary)) * u32::from(from.y.abs_diff(to.y));
    let y_crossing = u32::from(from.y.abs_diff(y_boundary)) * u32::from(from.x.abs_diff(to.x));
    (x_crossing <= y_crossing && is_wall_tile(to_x, from_y))
        || (y_crossing <= x_crossing && is_wall_tile(from_x, to_y))
}

pub(super) fn inside_base(point: PointPx, base: &BaseDef) -> bool {
    base.interior_px_rect.contains_px(point.x, point.y)
        || (base.door.px_rect.contains_px(point.x, point.y)
            && if base.door.inward_normal_y < 0 {
                point.y <= base.door.line.y1
            } else {
                point.y >= base.door.line.y1
            })
}

fn crosses_door_inward(from: PointPx, to: PointPx, base: &BaseDef) -> bool {
    let line = base.door.line;
    let crosses_y = if base.door.inward_normal_y < 0 {
        from.y > line.y1 && to.y <= line.y1
    } else {
        from.y < line.y1 && to.y >= line.y1
    };
    if !crosses_y {
        return false;
    }

    // Compare against the door endpoints at the intersection of the move
    // segment and the horizontal door line, without rounding that coordinate.
    let height = i64::from(from.y.abs_diff(to.y));
    let rise = i64::from(from.y.abs_diff(line.y1));
    let x = i64::from(from.x) * (height - rise) + i64::from(to.x) * rise;
    x >= i64::from(line.x1) * height && x < i64::from(line.x2) * height
}

fn validate_base_entry(
    room: &Account<Room>,
    own_base: u8,
    rival_base: Option<&Account<Base>>,
    from: PointPx,
    to: PointPx,
    now: u64,
) -> Result<()> {
    let Some(base) = BASES
        .iter()
        .find(|base| base.index != own_base && inside_base(to, base) && !inside_base(from, base))
    else {
        return Ok(());
    };
    let authority = room.players[usize::from(base.index)];
    require!(authority != Pubkey::default(), SnatchersError::DoorLocked);
    let rival_base = rival_base.ok_or(SnatchersError::InvalidRoomAccounts)?;
    let room_key = room.key();
    let (expected, _) =
        Pubkey::find_program_address(&[BASE_SEED, room_key.as_ref(), &[base.index]], &crate::ID);
    require_keys_eq!(
        rival_base.key(),
        expected,
        SnatchersError::InvalidRoomAccounts
    );
    require_keys_eq!(
        rival_base.room,
        room_key,
        SnatchersError::InvalidRoomAccounts
    );
    require_keys_eq!(
        rival_base.owner,
        authority,
        SnatchersError::InvalidRoomAccounts
    );
    require!(
        now >= rival_base.lock_until_slot,
        SnatchersError::DoorLocked
    );
    Ok(())
}
