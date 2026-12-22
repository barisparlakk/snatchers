//! A cheating client sends whatever it likes. These tests play one (GAME_DESIGN §4 and §8).

use super::*;

#[test]
fn a_speed_hack_never_beats_the_rolling_budget() {
    let ms_per_slot = game::DEVNET_MS_PER_SLOT;
    let window = game::ms_to_slots(1_000, ms_per_slot);
    let budget = u64::from(snatchers::instructions::move_player::BASE_DISTANCE_BUDGET_PX);
    let mut test = Movement::new(ms_per_slot as u16);
    let spawn = game::BASES[0].spawn;
    let mut accepted: Vec<(u64, u64)> = Vec::new();
    let mut sequence = 0;
    // Three seconds of full steps, sent every slot instead of every 100 ms.
    for slot in 1..=3 * window {
        test.warp(slot);
        sequence += 1;
        let x = if test.state().x == spawn.x {
            spawn.x + game::MAX_STEP_PX
        } else {
            spawn.x
        };
        match test.step(x, spawn.y, sequence) {
            Ok(()) => accepted.push((slot, u64::from(game::MAX_STEP_PX))),
            result => rejects(result, SnatchersError::TooFast),
        }
    }
    assert!(!accepted.is_empty());
    for &(start, _) in &accepted {
        let distance: u64 = accepted
            .iter()
            .filter(|(slot, _)| (start..start + window).contains(slot))
            .map(|(_, distance)| distance)
            .sum();
        assert!(
            distance <= budget,
            "{distance} px in the second from {start}"
        );
    }
}

#[test]
fn a_teleport_is_rejected_and_leaves_the_player_in_place() {
    let mut test = Movement::new(game::DEVNET_MS_PER_SLOT as u16);
    let spawn = game::BASES[0].spawn;
    let rival = game::BASES[usize::from(game::MAX_PLAYERS - 1)];
    let targets = [
        rival.pedestals[0].px,
        rival.spawn,
        game::BELT_START_PX,
        game::PointPx {
            x: spawn.x + game::MAX_STEP_PX + 1,
            y: spawn.y,
        },
    ];
    for target in targets {
        rejects(
            test.step_with_base(target.x, target.y, 1, Some(test.rival)),
            SnatchersError::TooFast,
        );
    }
    let player = test.state();
    assert_eq!((player.x, player.y), (spawn.x, spawn.y));
    assert_eq!(player.last_move_sequence, 0);
}

#[test]
fn no_single_step_clips_through_a_base_wall() {
    let mut test = Movement::new(game::DEVNET_MS_PER_SLOT as u16);
    for base in game::BASES {
        let inside = base.interior_px_rect;
        let (left, right) = (inside.x, inside.x + inside.w - 1);
        let (top, bottom) = (inside.y, inside.y + inside.h - 1);
        // One pixel into the wall, then the first pixel behind it. The columns at the left
        // edge of the room are away from the door.
        let wall = game::TILE_SIZE_PX;
        let attempts = [
            ((left, top), (left - 1, top), (left - 1 - wall, top)),
            ((right, top), (right + 1, top), (right + 1 + wall, top)),
            ((left, top), (left, top - 1), (left, top - 1 - wall)),
            (
                (left, bottom),
                (left, bottom + 1),
                (left, bottom + 1 + wall),
            ),
        ];
        for (from, in_wall, behind) in attempts {
            test.position(from.0, from.1);
            rejects(test.step(in_wall.0, in_wall.1, 1), SnatchersError::InWall);
            assert!(!game::is_wall_px(behind.0, behind.1));
            rejects(test.step(behind.0, behind.1, 1), SnatchersError::TooFast);
        }
    }
}

#[test]
fn a_locked_base_cannot_be_robbed_from_its_doorstep() {
    let mut test = Gameplay::new();
    let victim = game::BASES[1];
    for index in 0..game::PEDESTALS_PER_BASE {
        let creature = CreatureRec {
            id: index as u64,
            ..economy_creature()
        };
        test.set_pedestal(1, index, creature);
    }
    let base_key = test.seats[1].2;
    let mut base = test.base(1);
    base.lock_until_slot = u64::MAX;
    test.game.write(base_key, &base);

    let doorstep = game::PointPx {
        x: victim.door.line.x1.midpoint(victim.door.line.x2),
        y: victim.door.line.y1 + 1,
    };
    // Outside the back wall, as close to the first pedestal as a player can stand.
    let behind = game::PointPx {
        x: victim.pedestals[0].px.x,
        y: victim.px_rect.y - 1,
    };
    for point in [doorstep, behind] {
        assert!(!game::is_wall_px(point.x, point.y));
        test.position(0, point);
        for pedestal_idx in 0..game::PEDESTALS_PER_BASE as u8 {
            rejects(test.grab(1, pedestal_idx), SnatchersError::NotInRange);
        }
    }
    assert_eq!(test.base(1).pedestals, base.pedestals);
}

#[test]
fn a_rival_across_the_arena_cannot_tag() {
    let mut test = Gameplay::new();
    test.set_pedestal(1, 0, economy_creature());
    test.position(0, game::BASES[1].pedestals[0].px);
    test.grab(1, 0).unwrap();
    test.position(0, game::BASES[0].spawn);
    let tag = instruction::Tag {
        carrier_base_idx: 0,
    };
    rejects(test.raid(1, 0, tag), SnatchersError::NotInRange);
    assert!(test.player(0).carrying.is_some());
}

#[test]
fn a_player_cannot_act_for_another_seat_or_with_accounts_of_another_room() {
    let mut test = Gameplay::new();
    test.set_pedestal(1, 0, economy_creature());
    test.position(0, game::BASES[1].pedestals[0].px);
    let grab = test.raid_ix(
        0,
        1,
        instruction::Grab {
            base_idx: 1,
            pedestal_idx: 0,
        },
    );
    // Player 2 signs a grab for seat 0.
    let mut stolen_seat = grab.clone();
    stolen_seat.accounts[0].pubkey = test.players[2].pubkey();
    rejects(test.send(2, stolen_seat), SnatchersError::NotOwner);

    // The same two people sit in a second room, where the victim's base is empty.
    let (other, result) = test
        .game
        .create(game::MIN_PLAYERS, game::LOCAL_MS_PER_SLOT as u16);
    result.unwrap();
    for (index, player) in test.players.iter().take(2).enumerate() {
        test.game.join(other, player, index as u8).unwrap();
    }
    // Accounts: payer, room, player, session token, base, rival player, rival base.
    let foreign = [
        (2, player_pda(other, test.players[0].pubkey())),
        (4, base_pda(other, 0)),
        (5, player_pda(other, test.players[1].pubkey())),
        (6, base_pda(other, 1)),
    ];
    for (position, key) in foreign {
        let mut ix = grab.clone();
        ix.accounts[position].pubkey = key;
        assert!(test.send(0, ix).is_err(), "account {position}");
    }
    assert_eq!(test.base(1).pedestals[0], Some(economy_creature()));
    test.send(0, grab).unwrap();
}

/// `crank_tick` is open to everyone, so that a round survives a lost crank. It must not be worth
/// calling.
#[test]
fn extra_ticks_from_a_player_pay_nothing_and_cannot_ring_the_bell_early() {
    let mut test = Gameplay::new();
    test.set_pedestal(0, 0, economy_creature());
    let tick = crank_tick(test.room, &test.seats);
    let before = test.player(0).cash;
    let second = game::ms_to_slots(1_000, game::LOCAL_MS_PER_SLOT);
    for slot in 2..=1 + second {
        test.game.svm.warp_to_slot(slot);
        for _ in 0..3 {
            test.game.svm.expire_blockhash();
            test.send(0, tick.clone()).unwrap();
        }
    }
    let income = u64::from(economy_creature().income_milli);
    assert_eq!(test.player(0).cash, before + income);

    let end_slot = test.game.read::<Room>(test.room).end_slot;
    test.game.svm.warp_to_slot(end_slot - 1);
    test.game.svm.expire_blockhash();
    test.send(0, tick).unwrap();
    assert_eq!(test.game.read::<Room>(test.room).state, RoomState::Running);
    let mut end = build(
        accounts::EndRound {
            payer: test.players[0].pubkey(),
            room: test.room,
        },
        instruction::EndRound {},
    );
    end.accounts.extend(seat_metas(&test.seats));
    rejects(test.send(0, end), SnatchersError::RoundStillRunning);
}
