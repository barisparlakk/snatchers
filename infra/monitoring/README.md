# Monitoring

Watches the live game for free: the database checks the services every 5 minutes, a static page shows the results, and one script checks everything from your own machine.

| File | What it does |
|---|---|
| `../../apps/services/supabase/views/monitoring.sql` | The checks (pg_cron and pg_net) and the public `monitoring_*` views |
| `index.html`, `styles.css`, `dashboard.js`, `fonts/` | The dashboard. No build step and nothing loaded from other sites except Supabase |
| `config.example.js` | Copy it to `config.js` (git-ignored) with the project URL and the publishable key |
| `check.mjs` | Checks the site, faucet, watcher and faucet treasury now |

## Set up

1. Run `monitoring.sql` in the Supabase SQL Editor, or with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/services/supabase/views/monitoring.sql`. It is safe to run again.
2. Wait up to 5 minutes for the first checks. With `psql` you can run `call monitoring.run_checks();` to get them now. It has to be a statement of its own, outside a transaction, because it commits after each request.
3. Run `cp infra/monitoring/config.example.js infra/monitoring/config.js` and fill in both values. Use the publishable or anon key, never a secret one.
4. Open `infra/monitoring/index.html` in a browser. It also works from any static host. It reloads its numbers every minute.

## During the judging window

Before it starts, and again whenever something looks wrong:

```bash
node infra/monitoring/check.mjs
```

| Exit code | Meaning |
|---|---|
| 0 | All good |
| 1 | Something is down, or its answer is wrong |
| 2 | Everything answers, but something is slow, disconnected, or the treasury is under 2 SOL |

| What you see | What to do |
|---|---|
| Faucet and watcher both down | They are one process on Render. Look at its logs, then restart the service |
| Faucet up, watcher down | Read `/watcher/healthz`. A growing `lagMs` means the RPC is not answering, a growing `dbWriteErrors` means the database refuses writes |
| Treasury under 2 SOL | Send devnet SOL to `YzbmLuByEVgrLJarBFBDpMZE6Zv8XoL1hcHCozs24jy`. Each new player costs 0.05 |
| Site down | Look at the latest Vercel deployment and roll back if it is the cause |
| "No recent check" on the dashboard | The checks stopped, not the services. Run `select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;` |

## What the numbers mean

- **Response time** runs from the database sending a health request until it sees the whole answer. It is approximate, and it is not the delay a player feels on a move.
- **Watcher lag** is the time since the watcher last read the chain, as it reports itself.
- **Uptime** counts only checks that gave a result. A check without a result says something about pg_net, not about the service. An outage shorter than 5 minutes can fall between two checks.
- **Bots** run in the player's page, so there is no bot server to check. They count as up when rounds of the last 24 hours had bot seats and the watcher is up.
- **Rooms** count on the day the watcher first saw them. Rooms older than the watcher's first start all fall on that day.
- **Never settled** means no final result on Solana 30 minutes after the watcher first saw the round.
- Checks are kept for 14 days. Days and hours are UTC.
