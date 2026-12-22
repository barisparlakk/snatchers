-- Leaves rounds in which a player did nothing out of the leaderboards.
--
-- A guest who joins and never acts ends with exactly the starting cash of 120 (economy.startingCash
-- in packages/shared/game-config.json, stored as 120000 milli-cash) and owns nothing, so net_worth is
-- the same. Taking part leaves a mark in this table:
--   * Buying a creature costs cash, and the creature then earns income in small steps. Kept, sold or
--     lost to a thief, it moves final_cash or net_worth away from exactly 120000.
--   * Stealing, tagging and cashing out have their own counters.
-- So a result counts as idle only when all five values are untouched. Being robbed is no sign of play,
-- so stolen_from is not used. Walking around is not stored, so a guest who only walked is idle too.
--
-- The rule applies to each result, so an idle round does not add to rounds_played or total_net_worth
-- of a player who played other rounds. The rows stay in public.results and public_room_results.
-- Columns, grants and security settings are those of 20261221000002_views_and_rls.sql.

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
    and not (
      res.final_cash = 120000
      and res.net_worth = 120000
      and res.steals = 0
      and res.tags = 0
      and res.creatures_cashed_out = 0
    )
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
  'All-time public leaderboard across completed rooms (human players who took part).';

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
    and not (
      res.final_cash = 120000
      and res.net_worth = 120000
      and res.steals = 0
      and res.tags = 0
      and res.creatures_cashed_out = 0
    )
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
  'Rolling 24-hour public leaderboard across completed rooms (human players who took part).';

revoke all on
  public.leaderboard_all_time,
  public.leaderboard_daily
from anon, authenticated, public;

grant select on
  public.leaderboard_all_time,
  public.leaderboard_daily
to anon, authenticated, service_role;
