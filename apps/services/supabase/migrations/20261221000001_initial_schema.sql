-- Core schema for Snatchers off-chain services (rooms, results, telemetry, faucet_log).

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- rooms: indexed onchain rooms and round commit signatures
-- ---------------------------------------------------------------------------
create table public.rooms (
  id bigint primary key check (id >= 0),
  room_pda text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz,
  max_players smallint not null default 6 check (max_players between 1 and 6),
  humans smallint not null default 0 check (humans >= 0),
  bots smallint not null default 0 check (bots >= 0),
  status text not null default 'lobby'
    check (status in ('lobby', 'running', 'ended', 'settled')),
  winner text,
  start_slot bigint check (start_slot is null or start_slot >= 0),
  end_slot bigint check (end_slot is null or end_slot >= 0),
  commit_signatures text[] not null default '{}'::text[],
  constraint rooms_player_count_within_max check (humans + bots <= max_players)
);

comment on table public.rooms is
  'Indexed onchain rooms written by the room watcher: counts, lifecycle status, winner, and L1 commit signatures.';

create trigger rooms_set_updated_at
  before update on public.rooms
  for each row
  execute function public.set_updated_at();

create index idx_rooms_status_created_at
  on public.rooms (status, created_at desc);

create index idx_rooms_ended_at
  on public.rooms (ended_at desc)
  where ended_at is not null;

create index idx_rooms_winner
  on public.rooms (winner)
  where winner is not null;

-- ---------------------------------------------------------------------------
-- results: per-player round standings and cash-out stats
-- ---------------------------------------------------------------------------
create table public.results (
  id bigint generated always as identity primary key,
  room_id bigint not null references public.rooms (id) on delete cascade,
  player_pubkey text not null,
  display_name text,
  base_idx smallint check (base_idx is null or base_idx between 0 and 5),
  is_bot boolean not null default false,
  rank smallint check (rank is null or rank between 1 and 6),
  net_worth bigint not null default 0 check (net_worth >= 0),
  final_cash bigint not null default 0 check (final_cash >= 0),
  steals integer not null default 0 check (steals >= 0),
  stolen_from integer not null default 0 check (stolen_from >= 0),
  tags integer not null default 0 check (tags >= 0),
  biggest_steal_value bigint not null default 0 check (biggest_steal_value >= 0),
  creatures_cashed_out integer not null default 0 check (creatures_cashed_out >= 0),
  cashed_out_assets text[] not null default '{}'::text[],
  mvp_creature jsonb,
  created_at timestamptz not null default now(),
  constraint results_room_player_unique unique (room_id, player_pubkey)
);

comment on table public.results is
  'Per-player round outcomes: net worth, steals, tags, stolen-from count, and cashed-out Core NFTs.';

create index idx_results_room_id_net_worth
  on public.results (room_id, net_worth desc);

create index idx_results_player_pubkey_created_at
  on public.results (player_pubkey, created_at desc);

create index idx_results_humans_created_at
  on public.results (created_at desc, player_pubkey)
  where is_bot = false;

-- ---------------------------------------------------------------------------
-- telemetry: latency samples (input->echo / tx) and tx failures by error code
-- ---------------------------------------------------------------------------
create table public.telemetry (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  room_id bigint references public.rooms (id) on delete set null,
  player_pubkey text,
  session_id text,
  source text not null default 'client'
    check (source in ('client', 'bot', 'watcher', 'faucet', 'crank')),
  layer text not null default 'er'
    check (layer in ('er', 'l1', 'per', 'api')),
  event_type text not null
    check (event_type in ('latency_sample', 'tx_failure', 'tx_success')),
  action text not null,
  latency_ms double precision check (latency_ms is null or latency_ms >= 0),
  p50_ms double precision check (p50_ms is null or p50_ms >= 0),
  p95_ms double precision check (p95_ms is null or p95_ms >= 0),
  sample_count integer not null default 1 check (sample_count >= 1),
  error_code text,
  error_message text,
  tx_signature text,
  metadata jsonb not null default '{}'::jsonb,
  constraint telemetry_failure_has_error_code
    check (event_type <> 'tx_failure' or error_code is not null),
  constraint telemetry_latency_has_measurement
    check (event_type <> 'latency_sample' or latency_ms is not null or p50_ms is not null)
);

comment on table public.telemetry is
  'Private operational telemetry: action latency samples (p50/p95 or individual) and tx failures keyed by Anchor/RPC error code.';

create index idx_telemetry_created_at
  on public.telemetry (created_at desc);

create index idx_telemetry_event_type_action_created_at
  on public.telemetry (event_type, action, created_at desc);

create index idx_telemetry_error_code_created_at
  on public.telemetry (error_code, created_at desc)
  where error_code is not null;

create index idx_telemetry_room_id_created_at
  on public.telemetry (room_id, created_at desc)
  where room_id is not null;

-- ---------------------------------------------------------------------------
-- faucet_log: burner funding audit trail and IP/pubkey rate limiting
-- ---------------------------------------------------------------------------
create table public.faucet_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  burner_pubkey text not null,
  amount_lamports bigint not null check (amount_lamports > 0),
  ip_hash text not null,
  status text not null default 'confirmed'
    check (status in ('pending', 'confirmed', 'rejected', 'failed')),
  tx_signature text unique,
  reject_reason text,
  treasury_balance_lamports bigint
    check (treasury_balance_lamports is null or treasury_balance_lamports >= 0)
);

comment on table public.faucet_log is
  'Private faucet funding and rate-limit log keyed by burner pubkey and hashed requester IP.';

create index idx_faucet_log_ip_hash_created_at
  on public.faucet_log (ip_hash, created_at desc);

create index idx_faucet_log_burner_pubkey_created_at
  on public.faucet_log (burner_pubkey, created_at desc);

create index idx_faucet_log_created_at
  on public.faucet_log (created_at desc);
