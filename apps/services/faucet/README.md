# Snatchers Devnet Faucet Service

HTTP service that funds guest burner wallets with **0.05 devnet SOL** from the Snatchers treasury, backed by `public.faucet_log` in Supabase for rolling-window rate limiting and audit logging.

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

**Responses**

| Status | Body | Notes |
|---|---|---|
| `200 OK` | `{ "signature": "<tx-signature>", "amountLamports": 50000000 }` | Confirmed L1 transfer on Solana devnet. |
| `400 Bad Request` | `{ "error": "invalid_pubkey" }` | Missing, malformed, or non-canonical base58 `pubkey`. |
| `413 Payload Too Large` | `{ "error": "payload_too_large" }` | Request body exceeds 4 KiB. |
| `429 Too Many Requests` | `{ "error": "rate_limited", "retryAfterSec": 3542 }` | Exceeded per-IP or per-pubkey rolling-window limit. Includes `Retry-After` header. |
| `503 Service Unavailable` | `{ "error": "unavailable" }` | Treasury balance too low, Solana RPC failure, or Supabase failure. |

### `GET /health`

Returns live treasury balance and service readiness.

**Responses**

- `200 OK` when treasury can fund at least one request (`treasuryBalanceLamports >= amountLamports + feeBufferLamports`):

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

Configure allowed browser origins via `FAUCET_CORS_ORIGINS` (comma-separated, defaults to `http://localhost:3000`). Preflight `OPTIONS` requests return `204 No Content` with `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type`, and `Access-Control-Expose-Headers: Retry-After`.

## Rate Limiting & Privacy

Rate limits are enforced against `public.faucet_log` using a rolling window over rows with `status in ('pending', 'confirmed')`:

- **Default drip amount:** `50_000_000` lamports (`0.05 SOL`)
- **Default rolling window:** `3600` seconds (1 hour)
- **Default per-IP-hash limit:** `5` requests per window (allows a player or shared demo network to refresh burner keys while capping abuse)
- **Default per-pubkey limit:** `1` request per window
- **Audit trail:** Rejected (`429`) and failed (`503`) attempts are recorded in `public.faucet_log` (`status = 'rejected'` / `'failed'`, with `reject_reason`), and do not consume future grant quota.
- **IP privacy:** Client IPs are normalized (including IPv4-mapped IPv6 `::ffff:x.x.x.x`) and keyed-hashed with `HMAC-SHA256(FAUCET_IP_HASH_SALT, ip)`. Raw IPs are never stored or logged.

## Low-Balance Alerting

Whenever the treasury balance drops below `FAUCET_LOW_BALANCE_LAMPORTS` (default `2_000_000_000` = `2 SOL`), the service emits a structured JSON `warn` log (`event: "treasury_low_balance"`). If `FAUCET_ALERT_WEBHOOK_URL` is configured, it also POSTs a JSON payload (compatible with Discord/Slack/generic webhooks), throttled by `FAUCET_ALERT_COOLDOWN_SEC` (default `300` seconds).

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
| `FAUCET_TRUST_PROXY` | `false` | Set `true` behind a reverse proxy to read `CF-Connecting-IP` / `Fly-Client-IP` / `X-Forwarded-For`. |
| `FAUCET_AMOUNT_LAMPORTS` | `50000000` | Lamports transferred per request (`0.05 SOL`). |
| `FAUCET_FEE_BUFFER_LAMPORTS` | `10000` | Lamports reserved in treasury to cover transaction fees. |
| `FAUCET_RATE_LIMIT_WINDOW_SEC` | `3600` | Rolling rate-limit window in seconds. |
| `FAUCET_IP_LIMIT` | `5` | Max successful/in-flight drips per IP hash per window. |
| `FAUCET_PUBKEY_LIMIT` | `1` | Max successful/in-flight drips per burner pubkey per window. |
| `FAUCET_LOW_BALANCE_LAMPORTS` | `2000000000` | Low-balance alert threshold (`2 SOL`). |
| `FAUCET_ALERT_WEBHOOK_URL` | _(unset)_ | Optional HTTP(S) webhook URL for low-balance alerts. |
| `FAUCET_ALERT_COOLDOWN_SEC` | `300` | Minimum seconds between webhook alerts. |

## Running Locally

```bash
# Build services
pnpm --filter services build

# Start faucet server (with required env vars set)
pnpm --filter services start:faucet

# Run faucet tests (no network calls)
pnpm --filter services test
```
