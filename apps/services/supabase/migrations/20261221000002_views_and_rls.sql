-- Public leaderboard/room views and strict RLS policies.
-- Base tables are readable and writable only by service_role.
-- Public callers (anon, authenticated) can only SELECT from the curated public views.

-- ---------------------------------------------------------------------------
-- Public views
-- ---------------------------------------------------------------------------
create or replace view public.public_rooms as
select
  r.id,
  r.room_pda,
  r.created_at,
  r.started_at,
  r.ended_at,
  r.max_players,
  r.humans,
  r.bots,
  r.status,
  r.winner,
  r.commit_signatures
from public.rooms r;

comment on view public.public_rooms is
  'Public read-only projection of rooms for lobby and results pages.';

create or replace view public.public_room_results as
select
  res.id,
  res.room_id,
  r.status as room_status,
  r.ended_at as room_ended_at,
  res.player_pubkey,
  res.display_name,
  res.base_idx,
  res.is_bot,
  res.rank,
  res.net_worth,
  res.final_cash,
  res.steals,
  res.stolen_from,
  res.tags,
  res.biggest_steal_value,
  res.creatures_cashed_out,
  res.cashed_out_assets,
  res.mvp_creature,
  res.created_at
from public.results res
join public.rooms r on r.id = res.room_id;

comment on view public.public_room_results is
  'Public read-only per-room results projection for post-round summaries.';

create or replace view public.leaderboard_all_time as
with aggregated as (
  select
    res.player_pubkey,
    (array_agg(res.display_name order by coalesce(r.ended_at, res.created_at) desc)
      filter (where res.display_name is not null))[1] as display_name,
    count(*)::bigint as rounds_played,
    count(*) filter (where r.winner = res.player_pubkey or res.rank = 1)::bigint as wins,
    sum(res.net_worth)::bigint as total_net_worth,
    max(res.net_worth)::bigint as best_net_worth,
    sum(res.steals)::bigint as total_steals,
    sum(res.tags)::bigint as total_tags,
    max(res.biggest_steal_value)::bigint as biggest_steal_value,
    sum(res.creatures_cashed_out)::bigint as total_creatures_cashed_out,
    max(coalesce(r.ended_at, res.created_at)) as last_played_at
  from public.results res
  join public.rooms r on r.id = res.room_id
  where res.is_bot = false
    and r.status in ('ended', 'settled')
  group by res.player_pubkey
)
select
  row_number() over (
    order by
      total_net_worth desc,
      total_steals desc,
      wins desc,
      player_pubkey asc
  )::bigint as rank,
  player_pubkey,
  display_name,
  rounds_played,
  wins,
  total_net_worth,
  best_net_worth,
  total_steals,
  total_tags,
  biggest_steal_value,
  total_creatures_cashed_out,
  last_played_at
from aggregated;

comment on view public.leaderboard_all_time is
  'All-time public leaderboard across completed rooms (human players only).';

create or replace view public.leaderboard_daily as
with aggregated as (
  select
    res.player_pubkey,
    (array_agg(res.display_name order by coalesce(r.ended_at, res.created_at) desc)
      filter (where res.display_name is not null))[1] as display_name,
    count(*)::bigint as rounds_played,
    count(*) filter (where r.winner = res.player_pubkey or res.rank = 1)::bigint as wins,
    sum(res.net_worth)::bigint as total_net_worth,
    max(res.net_worth)::bigint as best_net_worth,
    sum(res.steals)::bigint as total_steals,
    sum(res.tags)::bigint as total_tags,
    max(res.biggest_steal_value)::bigint as biggest_steal_value,
    sum(res.creatures_cashed_out)::bigint as total_creatures_cashed_out,
    max(coalesce(r.ended_at, res.created_at)) as last_played_at
  from public.results res
  join public.rooms r on r.id = res.room_id
  where res.is_bot = false
    and r.status in ('ended', 'settled')
    and coalesce(r.ended_at, res.created_at) >= now() - interval '24 hours'
  group by res.player_pubkey
)
select
  row_number() over (
    order by
      total_net_worth desc,
      total_steals desc,
      wins desc,
      player_pubkey asc
  )::bigint as rank,
  player_pubkey,
  display_name,
  rounds_played,
  wins,
  total_net_worth,
  best_net_worth,
  total_steals,
  total_tags,
  biggest_steal_value,
  total_creatures_cashed_out,
  last_played_at
from aggregated;

comment on view public.leaderboard_daily is
  'Rolling 24-hour public leaderboard across completed rooms (human players only).';

-- ---------------------------------------------------------------------------
-- Row Level Security: enable on all base tables; only service_role may access
-- ---------------------------------------------------------------------------
alter table public.rooms enable row level security;
alter table public.results enable row level security;
alter table public.telemetry enable row level security;
alter table public.faucet_log enable row level security;

create policy rooms_service_role_all
  on public.rooms
  for all
  to service_role
  using (true)
  with check (true);

create policy results_service_role_all
  on public.results
  for all
  to service_role
  using (true)
  with check (true);

create policy telemetry_service_role_all
  on public.telemetry
  for all
  to service_role
  using (true)
  with check (true);

create policy faucet_log_service_role_all
  on public.faucet_log
  for all
  to service_role
  using (true)
  with check (true);

-- ---------------------------------------------------------------------------
-- Explicit role privileges (defense in depth alongside RLS)
-- ---------------------------------------------------------------------------
revoke all on table
  public.rooms,
  public.results,
  public.telemetry,
  public.faucet_log
from anon, authenticated, public;

revoke all on all sequences in schema public from anon, authenticated, public;

grant all on table
  public.rooms,
  public.results,
  public.telemetry,
  public.faucet_log
to service_role;

grant usage, select on all sequences in schema public to service_role;

revoke all on
  public.public_rooms,
  public.public_room_results,
  public.leaderboard_all_time,
  public.leaderboard_daily
from anon, authenticated, public;

grant select on
  public.public_rooms,
  public.public_room_results,
  public.leaderboard_all_time,
  public.leaderboard_daily
to anon, authenticated, service_role;
