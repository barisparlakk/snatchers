//! Edge cases of a steal (GAME_DESIGN §8 to §11). Each test is named after the rule it checks.

use super::*;

const VICTIM: usize = 1;

/// Two points in the lane of a base's door, on the door line and one step outside it.
fn doorway(base_idx: usize) -> (game::PointPx, game::PointPx) {
    let door = game::BASES[base_idx].door;
    let x = door.line.x1.midpoint(door.line.x2);
    let outside = door
        .line
        .y1
        .checked_add_signed(-20 * i16::from(door.inward_normal_y))
        .unwrap();
    (
        game::PointPx { x, y: door.line.y1 },
        game::PointPx { x, y: outside },
    )
}

/// Earns nothing, so income never moves the balances under test.
fn creature() -> CreatureRec {
    CreatureRec {
        income_milli: 0,
        ..economy_creature()
    }
}

impl Gameplay {
    /// Seat 0 has grabbed the creature on the victim's first pedestal.
    fn with_grabbed_creature() -> Self {
        let mut test = Self::new();
        load_noop_program(&mut test.game.svm, MAGIC_PROGRAM_ID);
        test.set_pedestal(VICTIM, 0, creature());
        test.position(0, game::BASES[VICTIM].pedestals[0].px);
        test.grab(VICTIM, 0).unwrap();
        test
    }

    fn tag_seat_0(&mut self) -> TxResult {
        self.raid(
            VICTIM,
            0,
            instruction::Tag {
                carrier_base_idx: 0,
            },
        )
    }

    fn walk(
        &mut self,
        point: game::PointPx,
        client_sequence: u64,
        rival: Option<usize>,
    ) -> TxResult {
        let ix = build(
            accounts::MovePlayer {
                payer: self.players[0].pubkey(),
                room: self.room,
                player: self.seats[0].1,
                session_token: None,
                rival_base: rival.map(|index| self.seats[index].2),
            },
            instruction::MovePlayer {
                x: point.x,
                y: point.y,
                client_sequence,
            },
        );
        self.send(0, ix)
    }

    fn lock_door(&mut self, seat: usize) -> TxResult {
        let ix = build(
            accounts::LockDoor {
                payer: self.players[seat].pubkey(),
                room: self.room,
                player: self.seats[seat].1,
                session_token: None,
                base: self.seats[seat].2,
            },
            instruction::LockDoor {},
        );
        self.send(seat, ix)
    }

    pub(super) fn player(&self, seat: usize) -> PlayerState {
        self.game.read(self.seats[seat].1)
    }

    pub(super) fn base(&self, seat: usize) -> Base {
        self.game.read(self.seats[seat].2)
    }

    /// Every place that holds the creature: pedestals, hands and the belt.
    fn copies(&self, creature_id: u64) -> usize {
        let on_pedestals = (0..self.seats.len())
            .flat_map(|seat| self.base(seat).pedestals)
            .flatten()
            .filter(|item| item.id == creature_id)
            .count();
        let carried = (0..self.seats.len())
            .filter_map(|seat| self.player(seat).carrying)
            .filter(|carry| carry.creature.id == creature_id)
            .count();
        let on_belt = self
            .game
            .read::<Room>(self.room)
            .conveyor
            .iter()
            .flatten()
            .filter(|item| item.creature.id == creature_id)
            .count();
        on_pedestals + carried + on_belt
    }
}

#[test]
fn a_thief_on_their_own_door_line_can_still_be_tagged_until_they_deposit() {
    let mut test = Gameplay::with_grabbed_creature();
    let (line, outside) = doorway(0);
    test.position(0, outside);
    test.walk(line, 1, None).unwrap();
    // The crossing counts exactly on the line, so the thief could deposit now.
    assert_eq!(
        test.player(0).deposit_crossing_creature_id,
        Some(creature().id)
    );

    test.position(VICTIM, outside);
    test.tag_seat_0().unwrap();
    assert_eq!(test.base(VICTIM).pedestals[0], Some(creature()));
    assert_eq!(test.player(0).deposit_crossing_creature_id, None);
    rejects(test.deposit(Some(VICTIM)), SnatchersError::NotCarrying);
    assert_eq!(test.copies(creature().id), 1);
}

#[test]
fn a_tag_after_the_deposit_is_too_late() {
    let mut test = Gameplay::with_grabbed_creature();
    let (line, outside) = doorway(0);
    test.position(0, outside);
    test.walk(line, 1, None).unwrap();
    test.deposit(Some(VICTIM)).unwrap();

    test.position(VICTIM, outside);
    rejects(test.tag_seat_0(), SnatchersError::NotCarrying);
    assert_eq!(test.base(VICTIM).pedestals[0], None);
    assert_eq!(test.base(0).pedestals[0].unwrap().id, creature().id);
    assert_eq!(test.player(0).stunned_until_slot, 0);
}

#[test]
fn one_carry_deposits_once() {
    let mut test = Gameplay::with_grabbed_creature();
    let (line, outside) = doorway(0);
    test.position(0, outside);
    test.walk(line, 1, None).unwrap();
    test.deposit(Some(VICTIM)).unwrap();
    let base = test.base(0);
    assert_eq!(base.pedestals[0].unwrap().steal_count, 1);

    test.game.svm.expire_blockhash();
    rejects(test.deposit(Some(VICTIM)), SnatchersError::NotCarrying);
    // Leaving and coming back empty-handed doesn't open a second deposit.
    test.walk(outside, 2, None).unwrap();
    test.walk(line, 3, None).unwrap();
    rejects(test.deposit(Some(VICTIM)), SnatchersError::NotCarrying);
    assert_eq!(test.base(0).pedestals, base.pedestals);
    assert_eq!(test.base(VICTIM).reserved_pedestals, 0);
    assert_eq!(test.copies(creature().id), 1);
}

#[test]
fn a_lock_keeps_rivals_out_but_lets_a_thief_inside_finish_and_leave() {
    let mut test = Gameplay::new();
    test.set_pedestal(VICTIM, 0, creature());
    let (line, outside) = doorway(VICTIM);
    test.position(0, outside);
    test.walk(line, 1, Some(VICTIM)).unwrap();
    test.lock_door(VICTIM).unwrap();
    assert!(test.base(VICTIM).lock_until_slot > 1);

    test.position(0, game::BASES[VICTIM].pedestals[0].px);
    test.grab(VICTIM, 0).unwrap();
    test.position(0, line);
    test.walk(outside, 2, None).unwrap();
    rejects(test.walk(line, 3, Some(VICTIM)), SnatchersError::DoorLocked);
    assert_eq!(test.player(0).carrying.unwrap().creature, creature());
}

#[test]
fn insurance_pays_for_a_finished_steal_and_never_for_a_tagged_one() {
    let payout = game::calc_creature_bank_value_milli(
        creature().species,
        creature().rarity,
        creature().mutation,
    ) * u64::from(game::INSURANCE_PAYOUT_BANK_VALUE_BPS)
        / 10_000;
    let covered_until = 1_000;
    let mut test = Gameplay::with_grabbed_creature();
    let base_key = test.seats[VICTIM].2;
    let mut base = test.base(VICTIM);
    base.insured_until_slot[0] = covered_until;
    test.game.write(base_key, &base);
    let cash = test.player(VICTIM).cash;

    test.position(VICTIM, game::BASES[VICTIM].pedestals[0].px);
    test.tag_seat_0().unwrap();
    assert_eq!(test.player(VICTIM).cash, cash);
    // The creature is home, so the cover the owner paid for is still running.
    assert_eq!(test.base(VICTIM).insured_until_slot[0], covered_until);

    let stun_ends = test.player(0).stunned_until_slot;
    test.game.svm.warp_to_slot(stun_ends);
    test.grab(VICTIM, 0).unwrap();
    let (line, outside) = doorway(0);
    test.position(0, outside);
    test.walk(line, 1, None).unwrap();
    test.deposit(Some(VICTIM)).unwrap();
    assert_eq!(test.player(VICTIM).cash, cash + payout);
    assert_eq!(test.base(VICTIM).insured_until_slot[0], 0);
}

#[test]
fn a_stunned_thief_cannot_grab_or_move_until_the_stun_ends() {
    let mut test = Gameplay::with_grabbed_creature();
    let pedestal = game::BASES[VICTIM].pedestals[0].px;
    test.position(VICTIM, pedestal);
    test.tag_seat_0().unwrap();
    let stun_ends = test.player(0).stunned_until_slot;
    assert_eq!(
        stun_ends,
        1 + game::ms_to_slots(game::TAG_STUN_DURATION_MS, game::LOCAL_MS_PER_SLOT)
    );

    let aside = game::PointPx {
        x: pedestal.x + 1,
        y: pedestal.y,
    };
    test.game.svm.warp_to_slot(stun_ends - 1);
    rejects(test.grab(VICTIM, 0), SnatchersError::Stunned);
    rejects(test.walk(aside, 1, None), SnatchersError::Stunned);
    test.game.svm.warp_to_slot(stun_ends);
    test.walk(aside, 1, None).unwrap();
    test.grab(VICTIM, 0).unwrap();
}

#[test]
fn a_thief_with_a_full_base_keeps_carrying_and_the_owner_can_take_it_back() {
    let mut test = Gameplay::with_grabbed_creature();
    for index in 0..game::PEDESTALS_PER_BASE {
        let filler = CreatureRec {
            id: 100 + index as u64,
            ..creature()
        };
        test.set_pedestal(0, index, filler);
    }
    let (line, outside) = doorway(0);
    test.position(0, outside);
    test.walk(line, 1, None).unwrap();
    rejects(test.deposit(Some(VICTIM)), SnatchersError::NoFreePedestal);
    assert_eq!(test.player(0).carrying.unwrap().creature, creature());

    test.position(VICTIM, outside);
    test.tag_seat_0().unwrap();
    assert_eq!(test.base(VICTIM).pedestals[0], Some(creature()));
    assert_eq!(test.copies(creature().id), 1);
}

#[test]
fn a_deposit_after_the_end_slot_fails_and_the_bell_returns_the_creature() {
    let mut test = Gameplay::with_grabbed_creature();
    let (line, outside) = doorway(0);
    test.position(0, outside);
    test.walk(line, 1, None).unwrap();
    let end_slot = test.game.read::<Room>(test.room).end_slot;
    // The round is over even if nobody has rung the bell yet.
    test.game.svm.warp_to_slot(end_slot);
    rejects(test.deposit(Some(VICTIM)), SnatchersError::RoundNotRunning);
    rejects(test.tag_seat_0(), SnatchersError::RoundNotRunning);

    let bell = crank_tick(test.room, &test.seats);
    test.send(0, bell).unwrap();
    assert_eq!(test.base(VICTIM).pedestals[0], Some(creature()));
    assert_eq!(test.base(VICTIM).reserved_pedestals, 0);
    rejects(test.deposit(Some(VICTIM)), SnatchersError::RoundNotRunning);
    assert_eq!(test.copies(creature().id), 1);
}
