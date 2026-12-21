# Snatchers Devnet Faucet Service

HTTP service that funds guest burner wallets with **0.05 devnet SOL** from the Snatchers treasury, backed by `public.faucet_log` in Supabase for rolling-window rate limiting and audit logging.

> **Deployment constraint — run exactly one instance.**
> Concurrency serialization (`KeyedLock`), the in-memory per-IP token bucket, the rejected-log deduplicator, and the `/health` balance cache assume a single Node.js process. No DB-side advisory locking is used in this service.

## HTTP Contract

All responses return `Content-Type: application/json; charset=utf-8` and `Cache-Control: no-store`.

### `POST /faucet`

Fund a burner wallet with `0.05 SOL` (`50_000_000` lamports by default).

**Request**

```http
POST /faucet HTTP/1.1
Content-Type: application/json

{ "pubkey": "<canonical base58 Solana public key>" }
```

- `Content-Type` must have media type `application/json` (returns `415` otherwise).
- When an `Origin` header is present, it must match `FAUCET_CORS_ORIGINS` (returns `403` otherwise).

**Responses**

| Status | Body | Notes |
|---|---|---|
| `200 OK` | `{ "signature": "<tx-signature>", "amountLamports": 50000000 }` | Confirmed L1 transfer on Solana devnet. |
| `400 Bad Request` | `{ "error": "invalid_pubkey" }` | Missing, malformed, or non-canonical base58 `pubkey`. |
| `403 Forbidden` | `{ "error": "forbidden_origin" }` | `Origin` header is present and not in `FAUCET_CORS_ORIGINS`. |
| `413 Payload Too Large` | `{ "error": "payload_too_large" }` | Request body exceeds 4 KiB (`Connection: close`). |
| `415 Unsupported Media Type` | `{ "error": "unsupported_media_type" }` | Request `Content-Type` is not `application/json`. |
| `429 Too Many Requests` | `{ "error": "rate_limited", "retryAfterSec": 3542 }` | Exceeded per-IP, per-pubkey, or global rolling-window limit (or in-memory IP burst bucket). Includes `Retry-After` header. |
| `503 Service Unavailable` | `{ "error": "unavailable" }` | Treasury balance below minimum (`amount + feeBuffer + 890_880` rent-exempt floor), Solana RPC failure, Supabase failure, or lock queue saturated. |

### `GET /health`

Returns treasury balance (cached for 15 s by default) and service readiness.

**Responses**

- `200 OK` when treasury can fund at least one request while staying rent-exempt (`treasuryBalanceLamports >= amountLamports + feeBufferLamports + 890_880`):

```json
{
  "ok": true,
  "treasuryPubkey": "<base58>",
  "treasuryBalanceLamports": 5000000000,
  "treasuryBalanceSol": 5,
  "lowBalance": false,
  "lowBalanceThresholdLamports": 2000000000,
  "amountLamports": 50000000
}
```

- `503 Service Unavailable` when the treasury cannot fund a request or RPC is unreachable (`ok: false`).

### CORS

Configure allowed browser origins via `FAUCET_CORS_ORIGINS` (comma-separated, defaults to `http://localhost:3000`). Preflight `OPTIONS` requests return `204 No Content` with `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type`, and `Access-Control-Expose-Headers: Retry-After`. `POST /faucet` rejects requests carrying a disallowed `Origin` with `403`.

## Rate Limiting, Double-Pay Safety & Privacy

Rate limits are enforced against `public.faucet_log` using a rolling window over quota-counting rows (`pending`, `confirmed`, and failed transfer attempts with `reject_reason = 'rpc_transfer_error'`):

- **Default drip amount:** `50_000_000` lamports (`0.05 SOL`)
- **Minimum treasury balance:** `amount + feeBuffer + 890_880` lamports (keeps the treasury system account above Solana's rent-exempt floor)
- **Default rolling window:** `3600` seconds (1 hour)
- **Default per-IP-hash limit:** `5` requests per window
- **Default per-pubkey limit:** `1` request per window
- **Default global limit:** `200` requests per window across all callers (`FAUCET_GLOBAL_LIMIT`)
- **Double-pay protection:** Transfers are signed before broadcast and the signature is written to the `pending` row. If send/confirm throws (e.g., confirmation timeout), the service checks `getSignatureStatuses` before marking the row failed; if the transaction landed, it marks `confirmed` and returns `200`. If it landed with an onchain error (`rpc_tx_failed`) or failed before broadcast (`insufficient_treasury_balance`, `rpc_balance_error`, `rpc_prepare_error`), quota is freed. Only ambiguous `rpc_transfer_error` rows (status `unknown`) continue to count toward IP, pubkey, and global quota.
- **DB/RPC flood protection:** An in-memory per-IP-hash token bucket and rate-limit cache sit in front of Supabase, at most one `rejected` row is written per key per window, lock queues are bounded (`503` past cap), and `/health` shares a single in-flight RPC fetch while caching balances for 15 s (and errors for 5 s).
- **Client IP trust (`FAUCET_CLIENT_IP_SOURCE`):** Only the configured source is trusted; all other forwarding headers are ignored:
  - `socket` (default): `req.socket.remoteAddress` (ignores all proxy headers)
  - `cf-connecting-ip`: reads only `CF-Connecting-IP` (**safe only when the origin cannot be reached except through Cloudflare**)
  - `fly-client-ip`: reads only `Fly-Client-IP` (**safe only when the origin cannot be reached except through Fly.io's proxy**)
  - `xff:<n>`: reads only `X-Forwarded-For`, taking the entry `n` hops from the right (`n >= 1`, e.g. `xff:1` for one trusted reverse proxy)
- **IP privacy & IPv6 bucketing:** Optional `:port` suffixes are stripped from IPv4/bracketed IPv6 addresses, IPv4-mapped IPv6 addresses (`::ffff:x.x.x.x`) are unwrapped to IPv4, IPv6 addresses are bucketed to their `/64` prefix, and all addresses are hashed with `HMAC-SHA256(FAUCET_IP_HASH_SALT, normalized)`. Raw IPs are never stored or logged.

## Low-Balance Alerting

Whenever the treasury balance drops below `FAUCET_LOW_BALANCE_LAMPORTS` (default `2_000_000_000` = `2 SOL`), the service emits a structured JSON `warn` log (`event: "treasury_low_balance"`). If `FAUCET_ALERT_WEBHOOK_URL` is configured, it dispatches a non-blocking JSON POST off the request path (compatible with Discord/Slack/generic webhooks), setting the cooldown (`FAUCET_ALERT_COOLDOWN_SEC`, default `300` seconds) only after a successful send.

## Environment Variables

### Required (reused from `.env.example` where applicable)

| Variable | Description |
|---|---|
| `SOLANA_RPC_URL` or `NEXT_PUBLIC_SOLANA_RPC_URL` | Solana RPC endpoint (devnet/localnet). |
| `SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key (required for `public.faucet_log` RLS). |
| `TREASURY_KEYPAIR` | Treasury Solana keypair as a JSON 64-byte array **or** a path to a Solana CLI JSON keypair file. Never commit or log. |
| `FAUCET_IP_HASH_SALT` | Secret server-side salt used for HMAC-SHA256 IP hashing. |

### Optional

| Variable | Default | Description |
|---|---|---|
| `FAUCET_PORT` | `4001` | HTTP listen port. |
| `FAUCET_HOST` | `0.0.0.0` | HTTP bind host. |
| `FAUCET_CORS_ORIGINS` | `http://localhost:3000` | Comma-separated CORS allow-list (or `*`). |
| `FAUCET_CLIENT_IP_SOURCE` | `socket` | Trusted client IP source: `socket`, `cf-connecting-ip`, `fly-client-ip`, or `xff:<n>` (`n` hops from right). |
| `FAUCET_AMOUNT_LAMPORTS` | `50000000` | Lamports transferred per request (`0.05 SOL`). |
| `FAUCET_FEE_BUFFER_LAMPORTS` | `10000` | Lamports reserved in treasury for transaction fees (added on top of the `890_880` rent-exempt floor). |
| `FAUCET_RATE_LIMIT_WINDOW_SEC` | `3600` | Rolling rate-limit window in seconds. |
| `FAUCET_IP_LIMIT` | `5` | Max quota-counting drips per IP hash per window. |
| `FAUCET_PUBKEY_LIMIT` | `1` | Max quota-counting drips per burner pubkey per window. |
| `FAUCET_GLOBAL_LIMIT` | `200` | Max quota-counting drips across all callers per window. |
| `FAUCET_LOW_BALANCE_LAMPORTS` | `2000000000` | Low-balance alert threshold (`2 SOL`). |
| `FAUCET_ALERT_WEBHOOK_URL` | _(unset)_ | Optional HTTP(S) webhook URL for low-balance alerts. |
| `FAUCET_ALERT_COOLDOWN_SEC` | `300` | Minimum seconds between successful webhook alerts. |
| `FAUCET_HEALTH_CACHE_TTL_MS` | `15000` | Cache TTL in ms for `GET /health` balance reads. |
| `FAUCET_HEALTH_ERROR_CACHE_TTL_MS` | `5000` | Cache TTL in ms for `GET /health` RPC errors. |
| `FAUCET_STORE_TIMEOUT_MS` | `5000` | Timeout in ms for Supabase HTTP requests. |
| `FAUCET_RPC_TIMEOUT_MS` | `15000` | Timeout in ms for Solana RPC operations. |
| `FAUCET_LOCK_MAX_QUEUE_PER_KEY` | `16` | Max queued requests per lock key before shedding with `503`. |
| `FAUCET_LOCK_MAX_TOTAL_QUEUE` | `256` | Max total queued lock acquisitions before shedding with `503`. |

## Running Locally

```bash
# Build services
pnpm --filter services build

# Start faucet server (with required env vars set)
pnpm --filter services start:faucet

# Run faucet tests (no network calls)
pnpm --filter services test
```
