# Snatchers Room Watcher

Off-chain indexer service (`apps/services/watcher`) that discovers onchain Snatchers rooms on Solana L1, follows delegated rounds on the MagicBlock Ephemeral Rollup (ER), and writes monotonic room and round-result rows into Supabase (`public.rooms` and `public.results`).

## Running

Build and start from the repository root:

```bash
pnpm install --frozen-lockfile
pnpm build
SUPABASE_URL="https://<project>.supabase.co" \
SUPABASE_SERVICE_ROLE_KEY="<service-role-key>" \
pnpm --filter services start:watcher
```

Run the watcher unit test suite (offline, no network or Docker required):

```bash
pnpm --filter services test
# or directly:
cd apps/services && pnpm exec vitest run --config watcher/vitest.config.ts
```

## Environment variables

| Variable | Required | Default / fallback | Description |
|---|---|---|---|
| `SUPABASE_URL` | Yes* | `NEXT_PUBLIC_SUPABASE_URL` | Supabase REST base URL (`http(s)://...`). |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | — | Service-role key for writing base tables under RLS. Never logged or included in errors. |
| `SOLANA_RPC_URL` | No | `NEXT_PUBLIC_SOLANA_RPC_URL` → `https://api.devnet.solana.com` | Solana L1 RPC endpoint. |
| `SOLANA_WS_URL` | No | `NEXT_PUBLIC_SOLANA_WS_URL` → derived from `SOLANA_RPC_URL` | Solana L1 WebSocket endpoint. |
| `ER_RPC_URL` | No | `NEXT_PUBLIC_ER_RPC_URL` → `https://devnet-eu.magicblock.app` | MagicBlock ER RPC endpoint. |
| `ER_WS_URL` | No | `NEXT_PUBLIC_ER_WS_URL` → derived from `ER_RPC_URL` / default | MagicBlock ER WebSocket endpoint. |
| `SNATCHERS_PROGRAM_ID` | No | `NEXT_PUBLIC_SNATCHERS_PROGRAM_ID` → SDK program ID | Snatchers game program address. |
| `WATCHER_PORT` | No | `4002` | HTTP port for `/healthz`. |
| `WATCHER_HOST` | No | `0.0.0.0` | Bind host for `/healthz`. |
| `WATCHER_DISCOVERY_POLL_MS` | No | `10000` | Slow L1 discovery & reconciliation interval (ms). |
| `WATCHER_SETTLE_POLL_MS` | No | `3000` | L1 poll interval for rooms awaiting finalization (ms). |
| `WATCHER_ER_POLL_MS` | No | `1000` | How often running rounds are read on the ER (ms), see [Following live rounds](#following-live-rounds). |
| `WATCHER_RESYNC_INTERVAL_MS` | No | `30000` | How often a live room without changes is handled again, to retry a failed write or join lookup (ms). |
| `WATCHER_MAX_ROOMS_PER_CYCLE` | No | `25` | Maximum rooms looked at per poll cycle, see [Room order](#room-order-and-parked-rooms). |
| `WATCHER_STORE_TIMEOUT_MS` | No | `5000` | Per-request Supabase HTTP timeout (ms). |
| `WATCHER_STORE_MAX_RETRIES` | No | `4` | Transient Supabase write retry count (exponential backoff). |
| `WATCHER_STORE_RETRY_BASE_MS` | No | `250` | Base retry backoff delay (ms). |
| `WATCHER_RPC_TIMEOUT_MS` | No | `15000` | RPC timeout setting (ms). |
| `WATCHER_MAX_LAG_MS` | No | `60000` | Chain-read lag threshold before `/healthz` reports `degraded` (`503`). |
| `WATCHER_FINISHER_SECRET_KEY` | No | — | Key that pays for finishing abandoned rounds, as a JSON array of 64 bytes. Turns the [finisher](#finishing-abandoned-rounds) on. Never logged. |
| `WATCHER_FINISH_GRACE_MS` | No | `90000` | How long after the end slot the pages in the room may finish the round themselves (ms). |

## Health endpoint and shutdown

- `GET /healthz` returns JSON with `ok`, `status` (`ok | degraded | stopping`), `uptimeMs`, `lastChainReadAt`, `lastWriteAt`, `roomsTracked`, `trackedRoomIds`, `settledRoomsCount`, `finisherEnabled`, `lagMs`, `eventLoopDelayP99Ms`, `connections.{l1,er}`, and operational `counters`, with `roundsFinished` and `finishErrors` among them. Returns HTTP `200` when healthy and `503` when degraded or stopping.
- `eventLoopDelayP99Ms` is how late the process ran, as the 99th percentile over the last one to two minutes. Everything in the process waits that long, the faucet included when both share one.
- Logs are newline-delimited JSON with automatic scrubbing of `SUPABASE_SERVICE_ROLE_KEY` and `WATCHER_FINISHER_SECRET_KEY`.
- On `SIGINT` or `SIGTERM`, the service marks `/healthz` as `stopping`, stops all L1 and ER reads, drains in-flight DB writes, closes the HTTP server, and exits cleanly.

## Lifecycle and column sources

A room is written only when one of its columns changed since the last successful write. A failed write is retried on the next snapshot or poll.

### Following live rounds

The watcher reads all live rooms on the ER with one `getMultipleAccounts` request per second. It does not subscribe to them: a subscription sends a message for every move of every player, and no result depends on a single move. The work is the same however often the players move. Accounts whose bytes did not change are not decoded, seat addresses are derived once per room, and rooms in the lobby or after the bell are read every 3 to 5 seconds.

Steals and tags come from comparing two reads. If a read leaves anything open, the watcher reads the transactions of that stretch from the history of one base. Every steal and tag is in there, but most moves are not. This covers:

- a grab and its tag within the same second,
- a stolen creature that was stored and sold within the same second,
- more than 3 seconds between two reads, or a restart during the round.

Work that can wait is spread out to 10 calls per second: join lookups, these transactions, and the L1 history of a room that settles. On the shared host each of these calls also waits up to half a second while the faucet answers a request.

### Room order and parked rooms

Three fifths of a cycle go to rooms that are new or changed, one fifth to live rooms, both newest first, and one fifth to the rooms that have waited longest. Unused places go to the others, so a new room is followed at once and every room gets its turn.

A room that was left behind is parked: nothing changed for 30 minutes, or its round is more than 10 minutes past its end slot and still not settled. The watcher stops reading it on the ER and looks at it every 10 minutes. It follows the room again as soon as something changes. Parking never changes the saved status, so an abandoned room keeps `lobby`, `running` or `ended`.

### Finishing abandoned rounds

The pages in a room end and settle its round. If all of them are closed, nobody does, and the round stays on the ER. With `WATCHER_FINISHER_SECRET_KEY` set, the watcher does it instead: `end_round` and the `settle_round` batches on the ER, then `finalize_room` on L1. Anyone may send these, so the key needs no rights, only a little SOL: one round costs the 5000 lamports of `finalize_room`.

- It waits `WATCHER_FINISH_GRACE_MS` after the end slot. Then it takes one room at a time, the newest first, parked ones included.
- It reads the room again before each step. A step that a page did first counts as done.
- After a failure it waits 30 seconds, then twice as long each time. After the fifth it logs `watcher_finish_given_up` and leaves the room alone until a restart.
- A room with an old layout is skipped. When the ER does not answer or the key has less than 0.001 SOL (`watcher_finisher_low_balance`), no room loses an attempt.
- A broken key only turns the finisher off and logs `watcher_finisher_disabled`.

The finisher never writes to the database. The watcher saves the result once it sees the room on L1.

### `public.rooms`

| Column | Source |
|---|---|
| `id` | `Room.id` (u64 validated against PostgreSQL `bigint` max `2^63 - 1`, serialized as decimal string). |
| `room_pda` | Derived `["room", id_le_bytes]` PDA (base58). |
| `status` | Monotonic lifecycle mapping: onchain `Lobby` → `lobby`, `Running` → `running`, `Settling` (ER bell rung) → `ended`, `Ended`/`Settled` (L1 `finalize_room` complete) → `settled`. Status never moves backwards and `settled` rows are never overwritten. |
| `max_players` | `Room.max_players` (`1..6`). |
| `humans`, `bots` | Count of occupied seats that are players / bots, see [Bots](#bots). |
| `started_at` | UTC time of the start slot, counted back from the first read that shows `Running` (preserved across updates). |
| `ended_at` | Watcher UTC timestamp when `Settling`/`Ended` or aborted closure is first observed (preserved across updates). |
| `winner` | Rank-1 `player_pubkey` from `results` once ended/settled; `null` for open rooms or aborted lobbies. |
| `start_slot`, `end_slot` | `Room.start_slot`, `Room.end_slot` (ER slots, serialized as decimal strings when non-zero). |
| `commit_signatures` | Deduplicated Solana L1 settlement/commit transaction signatures (`finalize_room` and ER→L1 commit callbacks, capped at 50). |

### `public.results`

Money columns (`net_worth`, `final_cash`, `biggest_steal_value`) and `mvp_creature.bank_value` are **milli-cash** (`1000 = 1 cash`), computed with integer `BigInt` arithmetic from `packages/shared` constants matching `docs/GAME_DESIGN.md` §2, §6, §11 and `programs/snatchers/src/constants.rs`.

| Column | Source |
|---|---|
| `room_id` | `Room.id` (`rooms` is always written before `results`). |
| `player_pubkey` | `PlayerState.authority` / occupied seat pubkey in `Room.players`. |
| `display_name` | `null` (no onchain name registry exists yet). |
| `base_idx` | Occupied seat index `0..5` (drives seat colors in web UI). |
| `is_bot` | See [Bots](#bots). The leaderboard views leave these rows out. |
| `rank` | `1..6`, sorted deterministically by `net_worth` desc, `steals` desc, `final_cash` desc, `player_pubkey` asc. |
| `final_cash` | `PlayerState.cash` (plus bank value of any carried bought creature if all 6 pedestals were full at the bell). |
| `net_worth` | `final_cash + Σ bank_value(creatures on own pedestals)` after returning carried creatures at the bell. |
| `steals`, `stolen_from` | A creature on a pedestal with a higher `steal_count` than before, or `CreatureStolen` events where the reads leave a gap. Counted once per creature and `steal_count`. |
| `biggest_steal_value` | Max bank value (milli-cash) among creatures stolen by this player, resolved from observed snapshots/pedestals. |
| `tags` | A stolen carry that ends while `stunned_until_slot` rises (`raid.rs::tag` is the only instruction that writes it), or the `tag` instruction itself where the reads leave a gap. Never guessed; stays `0` with a warning log when neither is there. |
| `creatures_cashed_out`, `cashed_out_assets` | Deduplicated `CreatureCashedOut` events parsed from L1 transactions for the room at settlement. |
| `mvp_creature` | Highest-value creature owned at round end as `{ species, rarity, mutation, bank_value }` with numeric IDs (or `null` if none). |

### Bots

A seat is a bot when `PlayerState.is_bot` is true, or when another player of the same room paid for its join. A guest's own page seats its bots with the ordinary `join_room`, so `is_bot` stays false for them, but the guest's wallet is the fee payer of their join transaction. Real players pay for their own join.

The watcher reads the fee payer from the seat's `join_room` transaction on L1, once per seat. Lobbies and running rounds are saved without waiting for it and corrected afterwards. A settlement waits for it. If the join is never found, the on-chain flag is kept and `seat_bot_status_unknown` is logged.

### Aborted lobbies

When an expired lobby is aborted and closed on L1 (`abort_room` + `finalize_room` closes the `Room` account), the watcher transitions its `public.rooms` row to `status = 'settled'`, `winner = null`, `ended_at = <now>`, with **zero rows in `public.results`**:
- Open-room queries on the landing page (`status=in.(lobby,running)`) exclude it immediately.
- Leaderboard views (`leaderboard_all_time`, `leaderboard_daily`) join `public.results`, so zero result rows cause zero leaderboard pollution.
- One missing read is not enough, because RPC nodes behind a load balancer lag. The room must be missing on both L1 and the ER in at least 3 consecutive checks over at least 30 seconds. An RPC error counts as unknown, and any sighting starts the count again.
- Only a room last known as `lobby` can be closed this way. A room that was ever seen running or ended, on chain or in the database, is left as it is.
- Because `settled` is monotonically terminal, a stale `lobby` write from another watcher instance cannot resurrect the closed room.

### Post-settlement `cash_out` handling

Because `cash_out` empties a pedestal on L1 immediately after `finalize_room`, results use the last pre-cash-out ER `Settling` state (with carried creatures returned), but only if it has every seat and agrees with L1. Otherwise L1 wins: its cash and pedestals are used, and the cashed-out creatures are added back with the traits seen on the ER. If the service was down and only sees L1 after a player has already cashed out, it parses `CreatureCashedOut` from L1 logs, reads the minted Metaplex Core asset's `Attributes` plugin (`Species`, `Rarity`, `Mutation`) to recover exact bank value and MVP candidacy, and logs `net_worth_incomplete` if an asset cannot be read rather than guessing.

### Failed reads during settlement

`settled` rows are final, so a room is not settled while an RPC error hides part of its history (L1 seats, L1 signatures and transactions, the join of a seat, Core asset traits, ER steal logs). It stays `ended` and is tried again after 2 seconds, doubling up to 30 seconds. The tenth failed attempt settles it with what is known and logs `settled_with_incomplete_history`.

## What is not available yet

- **Onchain `Tag` event**: `raid.rs::tag` does not emit an Anchor event, so tags are read from the live state or from the `tag` instruction. A round whose ER history is gone records `tags = 0` and logs `tags_not_available`.
- **Steals of a round after a long downtime**: the watcher reads the newest 500 transactions of one base, which covers a whole round. What the ER has already dropped by then is missing.
- **Player display names**: `display_name` is always written as `null` until a profile/name mapping exists.
- **Post-settlement cash-out updates after `settled`**: Once a room reaches `settled`, the watcher stops tracking it and never overwrites settled rows. Tracking later `cash_out` transactions after settlement would require an additive post-settlement listener.
- **Dedicated `aborted` room status**: The current schema constraint allows only `lobby | running | ended | settled`; aborted lobbies use `settled` with `winner = null` and no `results` rows.
- **Stolen creature value when sold while offline**: `CreatureStolen` carries `creature_id` rather than traits; if a creature is bought, stolen, and sold to the bank while the watcher is down, its steal count is still backfilled from ER logs when available, while `biggest_steal_value` cannot include it and logs `stolen_creature_value_unavailable`.
- **Bot seat filler / judge guarantees (B-16 part 2)**: Lives separately in `apps/bots`.
