-- RLS and privilege verification test for Snatchers Supabase schema.
-- Runs inside a rolled-back transaction so it leaves database state unchanged.
-- Execute with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/services/supabase/tests/rls.sql

begin;

-- 1. Verify RLS is enabled on all 4 base tables.
do $$
declare
  tbl text;
  rls_enabled boolean;
begin
  foreach tbl in array array['rooms', 'results', 'telemetry', 'faucet_log'] loop
    select c.relrowsecurity
      into rls_enabled
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = tbl;

    if coalesce(rls_enabled, false) is false then
      raise exception 'FAIL: RLS is not enabled on public.%', tbl;
    end if;
    raise notice 'PASS: RLS enabled on public.%', tbl;
  end loop;
end $$;

-- 2. Verify anon can read leaderboard and public views, and bots are excluded from leaderboards.
do $$
declare
  all_time_count integer;
  daily_count integer;
  rooms_count integer;
  room_results_count integer;
  bot_in_leaderboard integer;
begin
  set local role anon;

  select count(*) into all_time_count from public.leaderboard_all_time;
  select count(*) into daily_count from public.leaderboard_daily;
  select count(*) into rooms_count from public.public_rooms;
  select count(*) into room_results_count from public.public_room_results;

  if all_time_count < 2 then
    raise exception 'FAIL: expected >= 2 rows in leaderboard_all_time as anon, got %', all_time_count;
  end if;
  if daily_count < 2 then
    raise exception 'FAIL: expected >= 2 rows in leaderboard_daily as anon, got %', daily_count;
  end if;
  if rooms_count < 2 then
    raise exception 'FAIL: expected >= 2 rows in public_rooms as anon, got %', rooms_count;
  end if;
  if room_results_count < 6 then
    raise exception 'FAIL: expected >= 6 rows in public_room_results as anon, got %', room_results_count;
  end if;

  select count(*) into bot_in_leaderboard
    from public.leaderboard_all_time
   where player_pubkey like 'BotSeat%';
  if bot_in_leaderboard <> 0 then
    raise exception 'FAIL: bot leaked into leaderboard_all_time';
  end if;

  raise notice 'PASS: anon read public views (all_time=%, daily=%, rooms=%, room_results=%)',
    all_time_count, daily_count, rooms_count, room_results_count;

  reset role;
end $$;

-- 3. Verify anon CANNOT select from any private/base table (faucet_log, telemetry, rooms, results).
do $$
declare
  tbl text;
  blocked boolean;
begin
  set local role anon;

  foreach tbl in array array['faucet_log', 'telemetry', 'rooms', 'results'] loop
    blocked := false;
    begin
      execute format('select count(*) from public.%I', tbl);
    exception
      when insufficient_privilege then
        blocked := true;
    end;
    if not blocked then
      raise exception 'FAIL: anon was able to SELECT from public.%', tbl;
    end if;
    raise notice 'PASS: anon blocked from SELECT on public.%', tbl;
  end loop;

  reset role;
end $$;

-- 4. Verify anon CANNOT insert into any base table.
do $$
declare
  blocked boolean;
begin
  set local role anon;

  blocked := false;
  begin
    insert into public.rooms (id, status) values (999999, 'lobby');
  exception
    when insufficient_privilege then
      blocked := true;
  end;
  if not blocked then
    raise exception 'FAIL: anon was able to INSERT into public.rooms';
  end if;
  raise notice 'PASS: anon blocked from INSERT on public.rooms';

  blocked := false;
  begin
    insert into public.results (room_id, player_pubkey) values (1, 'AnonAttacker111111111111111111111111111111');
  exception
    when insufficient_privilege then
      blocked := true;
  end;
  if not blocked then
    raise exception 'FAIL: anon was able to INSERT into public.results';
  end if;
  raise notice 'PASS: anon blocked from INSERT on public.results';

  blocked := false;
  begin
    insert into public.telemetry (event_type, action, latency_ms) values ('latency_sample', 'move', 42.0);
  exception
    when insufficient_privilege then
      blocked := true;
  end;
  if not blocked then
    raise exception 'FAIL: anon was able to INSERT into public.telemetry';
  end if;
  raise notice 'PASS: anon blocked from INSERT on public.telemetry';

  blocked := false;
  begin
    insert into public.faucet_log (burner_pubkey, amount_lamports, ip_hash)
    values ('AnonBurner11111111111111111111111111111111', 50000000, 'deadbeef');
  exception
    when insufficient_privilege then
      blocked := true;
  end;
  if not blocked then
    raise exception 'FAIL: anon was able to INSERT into public.faucet_log';
  end if;
  raise notice 'PASS: anon blocked from INSERT on public.faucet_log';

  blocked := false;
  begin
    insert into public.public_rooms (id, status) values (999998, 'lobby');
  exception
    when insufficient_privilege then
      blocked := true;
  end;
  if not blocked then
    raise exception 'FAIL: anon was able to INSERT into public.public_rooms view';
  end if;
  raise notice 'PASS: anon blocked from INSERT on public.public_rooms view';

  reset role;
end $$;

-- 5. Verify authenticated role is likewise blocked from private tables and all writes.
do $$
declare
  tbl text;
  blocked boolean;
begin
  set local role authenticated;

  foreach tbl in array array['faucet_log', 'telemetry', 'rooms', 'results'] loop
    blocked := false;
    begin
      execute format('select count(*) from public.%I', tbl);
    exception
      when insufficient_privilege then
        blocked := true;
    end;
    if not blocked then
      raise exception 'FAIL: authenticated was able to SELECT from public.%', tbl;
    end if;
    raise notice 'PASS: authenticated blocked from SELECT on public.%', tbl;
  end loop;

  blocked := false;
  begin
    insert into public.faucet_log (burner_pubkey, amount_lamports, ip_hash)
    values ('AuthBurner11111111111111111111111111111111', 50000000, 'deadbeef');
  exception
    when insufficient_privilege then
      blocked := true;
  end;
  if not blocked then
    raise exception 'FAIL: authenticated was able to INSERT into public.faucet_log';
  end if;
  raise notice 'PASS: authenticated blocked from INSERT on public.faucet_log';

  reset role;
end $$;

-- 6. Verify RLS itself enforces isolation even if table grants were mistakenly added.
do $$
declare
  leaked_faucet integer;
  leaked_telemetry integer;
  rls_blocked boolean;
begin
  grant select, insert on public.faucet_log, public.telemetry to anon;

  set local role anon;

  select count(*) into leaked_faucet from public.faucet_log;
  select count(*) into leaked_telemetry from public.telemetry;

  if leaked_faucet <> 0 then
    raise exception 'FAIL: RLS allowed anon to read % rows from faucet_log', leaked_faucet;
  end if;
  if leaked_telemetry <> 0 then
    raise exception 'FAIL: RLS allowed anon to read % rows from telemetry', leaked_telemetry;
  end if;

  rls_blocked := false;
  begin
    insert into public.faucet_log (burner_pubkey, amount_lamports, ip_hash)
    values ('RlsTestBurner11111111111111111111111111111', 50000000, 'abcd');
  exception
    when insufficient_privilege then
      rls_blocked := true;
  end;
  if not rls_blocked then
    raise exception 'FAIL: RLS allowed anon to insert into faucet_log';
  end if;

  raise notice 'PASS: RLS alone blocks anon reads (0 rows) and writes on faucet_log & telemetry';

  reset role;
end $$;

-- 7. Verify service_role CAN read and write all 4 base tables.
do $$
declare
  faucet_count integer;
begin
  set local role service_role;

  insert into public.rooms (id, status, humans, bots)
  values (999991, 'ended', 1, 5);

  insert into public.results (room_id, player_pubkey, is_bot, rank, net_worth, steals, tags)
  values (999991, 'ServiceTestPlayer1111111111111111111111111', false, 1, 500000, 2, 1);

  insert into public.telemetry (room_id, event_type, action, error_code)
  values (999991, 'tx_failure', 'grab', 'NotInRange');

  insert into public.faucet_log (burner_pubkey, amount_lamports, ip_hash, status)
  values ('ServiceBurner11111111111111111111111111111', 50000000, 'cafebabe', 'confirmed');

  select count(*) into faucet_count
    from public.faucet_log
   where burner_pubkey = 'ServiceBurner11111111111111111111111111111';

  if faucet_count <> 1 then
    raise exception 'FAIL: service_role could not read back inserted faucet_log row';
  end if;

  raise notice 'PASS: service_role read/write succeeded on rooms, results, telemetry, faucet_log';

  reset role;
end $$;

rollback;
