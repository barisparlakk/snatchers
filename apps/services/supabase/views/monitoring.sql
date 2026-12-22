-- Monitoring for the live Snatchers services: uptime checks from inside the database, and the public
-- aggregate views that the dashboard in infra/monitoring reads.
--
-- How to apply
--   Run the whole file as `postgres`, after the migrations in ../migrations, either way:
--     * Supabase dashboard > SQL Editor > paste the file > Run
--     * psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/services/supabase/views/monitoring.sql
--   It runs in one transaction and is safe to run again: stored checks are kept, everything else is
--   replaced. It needs pg_cron and pg_net, which the project already uses. The first checks arrive
--   within five minutes. In psql, `call monitoring.run_checks();` makes them arrive now; it commits
--   after each request, so it must be a statement of its own, outside a transaction.
--
-- How to remove
--   select cron.unschedule('monitoring-checks');
--   drop schema monitoring cascade;   -- also drops the public.monitoring_* views
--
-- What is public
--   anon and authenticated can only SELECT the public.monitoring_* views. Those hold counts,
--   percentages and timings, never a player key or an IP address. The `monitoring` schema is private.
--
-- Changing a column type in public.rooms fails while these views exist. Drop the schema first (see
-- above; this loses the stored checks) or only the views, then run this file again.

begin;

create extension if not exists pg_cron;
create extension if not exists pg_net;

create schema if not exists monitoring;

comment on schema monitoring is
  'Private uptime checks behind the public.monitoring_* views. Not exposed by the API.';

-- ---------------------------------------------------------------------------
-- service_checks: one row per service and check, kept for 14 days
-- ---------------------------------------------------------------------------
create table if not exists monitoring.service_checks (
  id bigint generated always as identity primary key,
  checked_at timestamptz not null default now(),
  service text not null check (service in ('site', 'faucet', 'watcher')),
  up boolean,
  http_status integer,
  response_ms double precision check (response_ms is null or response_ms >= 0),
  failure text check (failure in ('timeout', 'network_error', 'http_status', 'not_ok', 'no_result')),
  watcher_lag_ms double precision check (watcher_lag_ms is null or watcher_lag_ms >= 0),
  watcher_db_write_errors bigint
    check (watcher_db_write_errors is null or watcher_db_write_errors >= 0)
);

comment on table monitoring.service_checks is
  'One uptime check of one service. Pruned after 14 days.';
comment on column monitoring.service_checks.up is
  'Null when pg_net returned nothing, so the check says nothing about the service.';
comment on column monitoring.service_checks.response_ms is
  'Approximate time from sending the request in the database to seeing the whole answer there. Null without an HTTP answer.';
comment on column monitoring.service_checks.watcher_lag_ms is
  'Time since the watcher last read the chain, as it reported itself.';
comment on column monitoring.service_checks.watcher_db_write_errors is
  'Failed database writes since the watcher process started. Goes back to 0 on a restart.';

create index if not exists idx_service_checks_checked_at
  on monitoring.service_checks (checked_at desc);

create index if not exists idx_service_checks_service_checked_at
  on monitoring.service_checks (service, checked_at desc);

-- ---------------------------------------------------------------------------
-- Turning a response into a check
-- ---------------------------------------------------------------------------

-- The body as a JSON object, or an empty object for anything else (an HTML error page, for example).
create or replace function monitoring.json_object_or_empty(body text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  parsed jsonb;
begin
  parsed := body::jsonb;
  return case when jsonb_typeof(parsed) = 'object' then parsed else '{}'::jsonb end;
exception
  when others then
    return '{}'::jsonb;
end;
$$;

-- A non-negative number from a JSON value, or null.
create or replace function monitoring.json_count(value jsonb)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(value) = 'number' and value::numeric >= 0 then value::numeric end;
$$;

-- Stores one check from the pg_net response for `request_id`. A missing response is stored as unknown.
create or replace function monitoring.record_check(
  service text,
  request_id bigint,
  sent_at timestamptz,
  answered_at timestamptz
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  response record;
  body jsonb;
  result text;
begin
  select r.status_code, r.content, r.timed_out, r.error_msg
    into response
    from net._http_response r
   where r.id = record_check.request_id;

  if not found then
    insert into monitoring.service_checks (checked_at, service, up, failure)
    values (sent_at, record_check.service, null, 'no_result');
    return;
  end if;

  -- The site answers with a page. The faucet and the watcher answer with JSON that has an `ok` field.
  body := case
    when record_check.service = 'site' then '{}'::jsonb
    else monitoring.json_object_or_empty(response.content)
  end;

  result := case
    -- Depending on its version, pg_net reports a timeout in the flag or only in the message.
    when response.status_code is null and
      (coalesce(response.timed_out, false) or response.error_msg ilike '%timeout%') then 'timeout'
    when response.status_code is null then 'network_error'
    when response.status_code not between 200 and 299 then 'http_status'
    when record_check.service <> 'site' and body -> 'ok' is distinct from 'true'::jsonb then 'not_ok'
  end;

  insert into monitoring.service_checks (
    checked_at, service, up, http_status, response_ms, failure,
    watcher_lag_ms, watcher_db_write_errors
  )
  values (
    sent_at,
    record_check.service,
    result is null,
    response.status_code,
    case
      when response.status_code is not null
        then greatest(extract(epoch from answered_at - sent_at) * 1000, 0)
    end,
    result,
    case
      when record_check.service = 'watcher' then monitoring.json_count(body -> 'lagMs')
    end,
    case
      when record_check.service = 'watcher'
        then trunc(monitoring.json_count(body #> '{counters,dbWriteErrors}'))
    end
  );
end;
$$;

-- Checks the three services one after another. Each request gets its own transaction and is waited for
-- here, because pg_net sends only after a commit, shows all responses of a batch at once, and stamps
-- `created` when the batch starts. Reading the clock here is the only way to a usable response time.
-- A procedure that commits cannot have a SET clause, so every name is written with its schema.
create or replace procedure monitoring.run_checks()
language plpgsql
as $$
declare
  services constant text[] := array['site', 'faucet', 'watcher'];
  urls constant text[] := array[
    'https://playsnatchers.vercel.app',
    'https://snatchers-faucet.onrender.com/health',
    'https://snatchers-faucet.onrender.com/watcher/healthz'
  ];
  request_timeout_ms constant integer := 20000;
  give_up_after constant interval := interval '25 seconds';
  request_id bigint;
  sent_at timestamptz;
  answered_at timestamptz;
begin
  for i in 1 .. array_length(services, 1) loop
    request_id := net.http_get(url := urls[i], timeout_milliseconds := request_timeout_ms);
    commit;
    sent_at := pg_catalog.clock_timestamp();

    loop
      perform pg_catalog.pg_sleep(0.02);
      perform 1 from net._http_response r where r.id = request_id;
      answered_at := pg_catalog.clock_timestamp();
      exit when found or answered_at - sent_at > give_up_after;
    end loop;

    perform monitoring.record_check(services[i], request_id, sent_at, answered_at);
    commit;
  end loop;

  delete from monitoring.service_checks
   where checked_at < pg_catalog.now() - interval '14 days';
end;
$$;

-- ---------------------------------------------------------------------------
-- Private helper view: one row per room, with the day it counts on
-- ---------------------------------------------------------------------------
drop view if exists
  public.monitoring_service_uptime,
  public.monitoring_bot_seats,
  public.monitoring_checks_hourly,
  public.monitoring_rooms_daily,
  public.monitoring_seats_daily,
  public.monitoring_latency_daily,
  public.monitoring_errors_daily;
drop view if exists monitoring.room_facts;

-- The rooms table has no onchain creation time. A room counts on the earliest time the watcher recorded
-- for it, so rooms that are older than the watcher's first start all fall on the day of that start.
create view monitoring.room_facts as
select
  r.humans,
  r.bots,
  f.first_seen_at,
  (f.first_seen_at at time zone 'UTC')::date as day,
  f.is_round,
  f.is_round and r.status = 'settled' as is_settled,
  -- A round lasts 5 minutes. After 30 minutes it should have settled on L1.
  f.is_round and r.status <> 'settled'
    and f.first_seen_at < now() - interval '30 minutes' as is_unsettled
from public.rooms r
cross join lateral (
  select
    least(r.created_at, r.started_at, r.ended_at) as first_seen_at,
    -- An aborted lobby is stored as settled too, but it never got a start slot.
    r.start_slot is not null or r.status in ('running', 'ended') as is_round
) f;

-- ---------------------------------------------------------------------------
-- Public aggregate views. All days and hours are UTC.
-- ---------------------------------------------------------------------------

-- Three rows, one per service, also before the first check.
create view public.monitoring_service_uptime as
select
  s.service,
  case
    when latest.checked_at < now() - interval '15 minutes' or latest.up is null then 'unknown'
    when latest.up then 'up'
    else 'down'
  end as current_status,
  latest.checked_at as last_checked_at,
  latest.http_status as last_http_status,
  latest.failure as last_failure,
  latest.response_ms as last_response_ms,
  latest.watcher_lag_ms as last_watcher_lag_ms,
  totals.checks_24h,
  totals.failed_checks_24h,
  -- Cut, not rounded, so that 100 always means that no check failed.
  trunc(100.0 * (totals.checks_24h - totals.failed_checks_24h) / nullif(totals.checks_24h, 0), 2)
    as uptime_24h_pct,
  totals.checks_14d,
  totals.failed_checks_14d,
  trunc(100.0 * (totals.checks_14d - totals.failed_checks_14d) / nullif(totals.checks_14d, 0), 2)
    as uptime_14d_pct,
  totals.first_checked_at
from (values (1, 'site'), (2, 'faucet'), (3, 'watcher')) as s (position, service)
left join lateral (
  select c.*
  from monitoring.service_checks c
  where c.service = s.service
  order by c.checked_at desc, c.id desc
  limit 1
) latest on true
cross join lateral (
  select
    count(*) filter (where c.up is not null and c.checked_at >= now() - interval '24 hours')
      as checks_24h,
    count(*) filter (where not c.up and c.checked_at >= now() - interval '24 hours')
      as failed_checks_24h,
    count(*) filter (where c.up is not null) as checks_14d,
    count(*) filter (where not c.up) as failed_checks_14d,
    min(c.checked_at) as first_checked_at
  from monitoring.service_checks c
  where c.service = s.service
    and c.checked_at >= now() - interval '14 days'
) totals
order by s.position;

comment on view public.monitoring_service_uptime is
  'Current status and uptime of the site, the faucet and the watcher. Unknown when the last check is missing, over 15 minutes old or gave no result. Checks without a result do not count in the uptime.';

-- One row. Bots run in the guest's page, so there is no bot process to check.
create view public.monitoring_bot_seats as
select
  case
    when w.current_status <> 'up' then 'unknown'
    when rounds.rounds_24h = 0 then 'no_rounds'
    when rounds.rounds_with_bots_24h = 0 then 'no_bots'
    else 'up'
  end as current_status,
  w.current_status as watcher_status,
  rounds.rounds_24h,
  rounds.rounds_with_bots_24h,
  rounds.last_round_with_bots_at
from public.monitoring_service_uptime w
cross join (
  select
    count(*) filter (where f.first_seen_at >= now() - interval '24 hours') as rounds_24h,
    count(*) filter (where f.bots > 0 and f.first_seen_at >= now() - interval '24 hours')
      as rounds_with_bots_24h,
    max(f.first_seen_at) filter (where f.bots > 0) as last_round_with_bots_at
  from monitoring.room_facts f
  where f.is_round
) rounds
where w.service = 'watcher';

comment on view public.monitoring_bot_seats is
  'Whether rounds of the last 24 hours had bot seats. Unknown while the watcher that records rounds is not up.';

-- The last 24 clock hours for every service. Hours without a check have 0 checks and null timings.
create view public.monitoring_checks_hourly as
select
  h.hour,
  s.service,
  count(c.up) as checks,
  count(*) filter (where not c.up) as failed_checks,
  count(c.id) - count(c.up) as checks_without_result,
  percentile_cont(0.5) within group (order by c.response_ms) as response_p50_ms,
  percentile_cont(0.95) within group (order by c.response_ms) as response_p95_ms,
  percentile_cont(0.5) within group (order by c.watcher_lag_ms) as watcher_lag_p50_ms,
  percentile_cont(0.95) within group (order by c.watcher_lag_ms) as watcher_lag_p95_ms
from generate_series(
  date_trunc('hour', now(), 'UTC') - interval '23 hours',
  date_trunc('hour', now(), 'UTC'),
  interval '1 hour'
) as h (hour)
cross join (values ('site'), ('faucet'), ('watcher')) as s (service)
left join monitoring.service_checks c
  on c.service = s.service
  and c.checked_at >= h.hour
  and c.checked_at < h.hour + interval '1 hour'
group by h.hour, s.service;

comment on view public.monitoring_checks_hourly is
  'Checks, failures, response time and watcher lag per service for the last 24 clock hours. Response time is measured from the database to the health URL; it is not player move latency.';

-- Every day from the first recorded room until today, also days without rooms.
create view public.monitoring_rooms_daily as
select
  d.day::date as day,
  count(f.day) as rooms,
  count(*) filter (where f.is_round) as rounds,
  count(*) filter (where not f.is_round) as rooms_without_round,
  count(*) filter (where f.is_settled) as rounds_settled
from (select min(day) as first_day from monitoring.room_facts) b
cross join lateral generate_series(
  b.first_day::timestamp,
  (now() at time zone 'UTC')::date::timestamp,
  interval '1 day'
) as d (day)
left join monitoring.room_facts f on f.day = d.day::date
group by d.day;

comment on view public.monitoring_rooms_daily is
  'Rooms per day, and how many of them became a round. A room counts on the day the watcher first saw it.';

create view public.monitoring_seats_daily as
select
  d.day::date as day,
  count(f.day) as rounds,
  coalesce(sum(f.humans), 0)::bigint as human_seats,
  coalesce(sum(f.bots), 0)::bigint as bot_seats,
  count(*) filter (where f.bots > 0) as rounds_with_bots,
  trunc(100.0 * sum(f.bots) / nullif(sum(f.humans + f.bots), 0), 1) as bot_seats_pct
from (select min(day) as first_day from monitoring.room_facts where is_round) b
cross join lateral generate_series(
  b.first_day::timestamp,
  (now() at time zone 'UTC')::date::timestamp,
  interval '1 day'
) as d (day)
left join monitoring.room_facts f on f.day = d.day::date and f.is_round
group by d.day;

comment on view public.monitoring_seats_daily is
  'Human and bot seats in the rounds of each day. A seat is human unless the watcher knows that it is a bot, so scripted test wallets count as human.';

-- Only days with checks.
create view public.monitoring_latency_daily as
select
  (c.checked_at at time zone 'UTC')::date as day,
  c.service,
  count(c.response_ms) as response_samples,
  percentile_cont(0.5) within group (order by c.response_ms) as response_p50_ms,
  percentile_cont(0.95) within group (order by c.response_ms) as response_p95_ms,
  count(c.watcher_lag_ms) as watcher_lag_samples,
  percentile_cont(0.5) within group (order by c.watcher_lag_ms) as watcher_lag_p50_ms,
  percentile_cont(0.95) within group (order by c.watcher_lag_ms) as watcher_lag_p95_ms
from monitoring.service_checks c
where c.checked_at >= now() - interval '14 days'
group by 1, 2;

comment on view public.monitoring_latency_daily is
  'p50 and p95 per day of the health check response time, measured from the database, and of the watcher lag behind the chain. This is not player move latency.';

-- Every day from the first check or room until today. Percentages are null on days without a sample.
create view public.monitoring_errors_daily as
with checks as (
  select
    (c.checked_at at time zone 'UTC')::date as day,
    count(c.up) as checks,
    count(*) filter (where not c.up) as failed_checks,
    count(*) - count(c.up) as checks_without_result,
    -- The counter only grows until the watcher restarts, then it starts from 0 again.
    sum(
      case
        when c.previous_errors is null then 0
        when c.watcher_db_write_errors >= c.previous_errors
          then c.watcher_db_write_errors - c.previous_errors
        else c.watcher_db_write_errors
      end
    )::bigint as db_write_errors
  from (
    select
      s.*,
      lag(s.watcher_db_write_errors) over (
        partition by s.service, s.watcher_db_write_errors is null
        order by s.checked_at, s.id
      ) as previous_errors
    from monitoring.service_checks s
    where s.checked_at >= now() - interval '14 days'
  ) c
  group by 1
),
rounds as (
  select
    f.day,
    count(*) as rounds,
    count(*) filter (where f.is_unsettled) as rounds_not_settled
  from monitoring.room_facts f
  where f.is_round
    and (f.is_settled or f.is_unsettled)
  group by f.day
),
bounds as (
  select least((select min(day) from checks), (select min(day) from rounds)) as first_day
)
select
  d.day::date as day,
  coalesce(c.checks, 0) as checks,
  coalesce(c.failed_checks, 0) as failed_checks,
  coalesce(c.checks_without_result, 0) as checks_without_result,
  round(100.0 * c.failed_checks / nullif(c.checks, 0), 2) as failed_checks_pct,
  c.db_write_errors as watcher_db_write_errors,
  coalesce(r.rounds, 0) as finished_rounds,
  coalesce(r.rounds_not_settled, 0) as rounds_not_settled,
  round(100.0 * r.rounds_not_settled / nullif(r.rounds, 0), 2) as rounds_not_settled_pct
from bounds b
cross join lateral generate_series(
  b.first_day::timestamp,
  (now() at time zone 'UTC')::date::timestamp,
  interval '1 day'
) as d (day)
left join checks c on c.day = d.day::date
left join rounds r on r.day = d.day::date;

comment on view public.monitoring_errors_daily is
  'Failed service checks, failed database writes of the watcher, and rounds that did not settle on L1 within 30 minutes, per day.';

-- ---------------------------------------------------------------------------
-- Access: the table and the check code are private, the views are read-only
-- ---------------------------------------------------------------------------
alter table monitoring.service_checks enable row level security;

drop policy if exists service_checks_service_role_all on monitoring.service_checks;
create policy service_checks_service_role_all
  on monitoring.service_checks
  for all
  to service_role
  using (true)
  with check (true);

revoke all on schema monitoring from anon, authenticated, public;
revoke all on all tables in schema monitoring from anon, authenticated, public;
revoke all on all sequences in schema monitoring from anon, authenticated, public;
revoke all on all routines in schema monitoring from anon, authenticated, public;

grant usage on schema monitoring to service_role;
grant all on monitoring.service_checks to service_role;
grant select on monitoring.room_facts to service_role;
grant usage, select on all sequences in schema monitoring to service_role;

revoke all on
  public.monitoring_service_uptime,
  public.monitoring_bot_seats,
  public.monitoring_checks_hourly,
  public.monitoring_rooms_daily,
  public.monitoring_seats_daily,
  public.monitoring_latency_daily,
  public.monitoring_errors_daily
from anon, authenticated, public;

grant select on
  public.monitoring_service_uptime,
  public.monitoring_bot_seats,
  public.monitoring_checks_hourly,
  public.monitoring_rooms_daily,
  public.monitoring_seats_daily,
  public.monitoring_latency_daily,
  public.monitoring_errors_daily
to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Schedule: every 5 minutes. The offset keeps the checks away from the faucet ping at :00, :10, ...,
-- which would otherwise share a pg_net batch with a check and slow its response time down.
-- ---------------------------------------------------------------------------
select cron.schedule('monitoring-checks', '2-59/5 * * * *', 'call monitoring.run_checks()');

-- Lets the API see the new views right away.
notify pgrst, 'reload schema';

commit;
