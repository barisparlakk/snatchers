# Snatchers Supabase Schema

Local Supabase project configuration, SQL migrations, seed data, generated TypeScript types, and RLS verification tests for Snatchers off-chain services (`apps/services`).

## Schema overview

- `public.rooms` — indexed onchain rooms, human/bot counts, status, winner, and L1 commit signatures.
- `public.results` — per-player round outcomes (net worth, steals, stolen-from count, tags, cashed-out Core NFTs). Money columns and `mvp_creature.bank_value` are milli-cash, like `PlayerState.cash` onchain (1000 = 1 cash).
- `public.telemetry` — input-to-echo / transaction latency samples and transaction failures keyed by error code.
- `public.faucet_log` — burner funding log and IP-hash / pubkey rate-limiting audit trail.

### Public views

- `public.leaderboard_all_time` — all-time human-player leaderboard across completed rooms.
- `public.leaderboard_daily` — rolling 24-hour human-player leaderboard across completed rooms.
- `public.public_rooms` — public room summary projection.
- `public.public_room_results` — public per-room results projection.

### Access model (RLS + grants)

- RLS is enabled on all four base tables (`rooms`, `results`, `telemetry`, `faucet_log`).
- Only `service_role` can read or write base tables.
- `anon` and `authenticated` roles can only `SELECT` from the public views (`leaderboard_all_time`, `leaderboard_daily`, `public_rooms`, `public_room_results`) and cannot read `faucet_log`, raw `telemetry`, or write anywhere.

## Local commands

Run from the repository root (requires a running Docker daemon):

```bash
# Start local Supabase stack
npx supabase@latest start --workdir apps/services

# Reset database, apply all migrations, and run seed.sql
npx supabase@latest db reset --workdir apps/services

# Regenerate TypeScript database types
npx supabase@latest gen types typescript --local --schema public --workdir apps/services > apps/services/supabase/database.types.ts

# Run RLS verification tests (inside a rolled-back transaction)
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f apps/services/supabase/tests/rls.sql

# Stop local stack when done
npx supabase@latest stop --workdir apps/services
```
