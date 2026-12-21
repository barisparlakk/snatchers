-- Local development seed data for Snatchers.
-- Applied automatically by `supabase db reset`.

insert into public.rooms (
  id,
  room_pda,
  created_at,
  started_at,
  ended_at,
  max_players,
  humans,
  bots,
  status,
  winner,
  start_slot,
  end_slot,
  commit_signatures
) values
  (
    1,
    'Room111111111111111111111111111111111111111',
    now() - interval '3 days',
    now() - interval '3 days' + interval '5 seconds',
    now() - interval '3 days' + interval '5 minutes 5 seconds',
    6,
    2,
    4,
    'settled',
    'HumanAlpha111111111111111111111111111111111',
    1000,
    7000,
    array['5StealCommitSig1111111111111111111111111111111111111111111111111']
  ),
  (
    2,
    'Room222222222222222222222222222222222222222',
    now() - interval '2 hours',
    now() - interval '2 hours' + interval '4 seconds',
    now() - interval '1 hour 55 minutes',
    6,
    2,
    4,
    'ended',
    'HumanBeta2222222222222222222222222222222222',
    8000,
    14000,
    array[
      '5StealCommitSig2222222222222222222222222222222222222222222222222',
      '5EndCommitSig222222222222222222222222222222222222222222222222222'
    ]
  )
on conflict (id) do nothing;

insert into public.results (
  room_id,
  player_pubkey,
  display_name,
  base_idx,
  is_bot,
  rank,
  net_worth,
  final_cash,
  steals,
  stolen_from,
  tags,
  biggest_steal_value,
  creatures_cashed_out,
  cashed_out_assets,
  mvp_creature
) values
  (
    1,
    'HumanAlpha111111111111111111111111111111111',
    'Alpha',
    0,
    false,
    1,
    1420000,
    520000,
    3,
    1,
    2,
    450000,
    2,
    array['Asset11111111111111111111111111111111111111', 'Asset22222222222222222222222222222222222222'],
    '{"species": 11, "rarity": 3, "mutation": 1, "bank_value": 450000}'::jsonb
  ),
  (
    1,
    'HumanBeta2222222222222222222222222222222222',
    'Beta',
    1,
    false,
    2,
    980000,
    380000,
    1,
    2,
    1,
    200000,
    1,
    array['Asset33333333333333333333333333333333333333'],
    '{"species": 8, "rarity": 2, "mutation": 0, "bank_value": 200000}'::jsonb
  ),
  (
    1,
    'BotSeat111111111111111111111111111111111111',
    'Bot-1',
    2,
    true,
    3,
    760000,
    260000,
    2,
    1,
    1,
    150000,
    0,
    '{}'::text[],
    null
  ),
  (
    2,
    'HumanBeta2222222222222222222222222222222222',
    'Beta',
    0,
    false,
    1,
    1850000,
    650000,
    4,
    0,
    3,
    600000,
    3,
    array['Asset44444444444444444444444444444444444444'],
    '{"species": 10, "rarity": 3, "mutation": 2, "bank_value": 600000}'::jsonb
  ),
  (
    2,
    'HumanAlpha111111111111111111111111111111111',
    'Alpha',
    1,
    false,
    2,
    1120000,
    420000,
    1,
    2,
    1,
    300000,
    1,
    '{}'::text[],
    null
  ),
  (
    2,
    'BotSeat222222222222222222222222222222222222',
    'Bot-2',
    2,
    true,
    3,
    890000,
    390000,
    1,
    1,
    0,
    120000,
    0,
    '{}'::text[],
    null
  )
on conflict (room_id, player_pubkey) do nothing;

insert into public.telemetry (
  room_id,
  player_pubkey,
  source,
  layer,
  event_type,
  action,
  latency_ms,
  p50_ms,
  p95_ms,
  sample_count,
  error_code,
  error_message
) values
  (
    2,
    'HumanBeta2222222222222222222222222222222222',
    'client',
    'er',
    'latency_sample',
    'move',
    82.4,
    80.0,
    124.5,
    20,
    null,
    null
  ),
  (
    2,
    'HumanAlpha111111111111111111111111111111111',
    'client',
    'er',
    'tx_failure',
    'move',
    95.1,
    null,
    null,
    1,
    'DoorLocked',
    'Rival base door is locked'
  );

insert into public.faucet_log (
  burner_pubkey,
  amount_lamports,
  ip_hash,
  status,
  tx_signature,
  treasury_balance_lamports
) values
  (
    'BurnerSeed111111111111111111111111111111111',
    50000000,
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'confirmed',
    '5FaucetSeedTxSig111111111111111111111111111111111111111111111111',
    4950000000
  )
on conflict (tx_signature) do nothing;
