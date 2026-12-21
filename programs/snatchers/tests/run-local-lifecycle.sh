#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../.."
: "${NODE_PATH:?Put the Node test dependencies and ephemeral-validator 2.0.3 on NODE_PATH}"
stack_dir="$(node -p 'require("node:path").dirname(require.resolve("@magicblock-labs/ephemeral-validator/package.json"))')"
test "$(node -p 'require("@magicblock-labs/ephemeral-validator/package.json").version')" = 2.0.3
: "${MB_STACK_BASE_PORT:=8899}" "${MB_STACK_ER_PORT:=7799}" "${MB_STACK_PUBLIC_PORT:=6699}"
export MB_STACK_BASE_PORT MB_STACK_ER_PORT MB_STACK_PUBLIC_PORT

for port in "$MB_STACK_BASE_PORT" "$((MB_STACK_BASE_PORT + 1))" "$((MB_STACK_BASE_PORT + 2))" "$MB_STACK_ER_PORT" \
    "$((MB_STACK_ER_PORT + 1))" "$MB_STACK_PUBLIC_PORT" "$((MB_STACK_PUBLIC_PORT + 1))"; do
    if ss -H -ltn "sport = :$port" | grep -q .; then
        printf 'Port %s is in use. Set alternate MB_STACK ports.\n' "$port" >&2
        exit 1
    fi
done

test_dir="$(mktemp -d /tmp/snatchers-lifecycle.XXXXXXXX)"
stack_pid=
cleanup() {
    if [[ -n "$stack_pid" ]]; then
        kill -INT -- "-$stack_pid" 2>/dev/null || true
        wait "$stack_pid" 2>/dev/null || true
        kill -TERM -- "-$stack_pid" 2>/dev/null || true
    fi
    rm -rf -- "$test_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export SNATCHERS_E2E_WALLET="$test_dir/payer.json"
solana-keygen new --silent --no-bip39-passphrase --outfile "$SNATCHERS_E2E_WALLET" >/dev/null
payer="$(solana-keygen pubkey "$SNATCHERS_E2E_WALLET")"

export SNATCHERS_E2E=local
export SNATCHERS_L1_RPC="http://127.0.0.1:$MB_STACK_BASE_PORT"
export SNATCHERS_ER_RPC="http://127.0.0.1:$MB_STACK_ER_PORT"
program_id=DksrHYcu5MKkbMowXK4XRD5ZWLgSiEBTR2rnTnS9VQry
mkdir -p target
export RUST_LOG="${RUST_LOG:-warn}"
artifact="$PWD/target/deploy/snatchers.so"
setsid bash -c 'cd "$1"; shift; exec node "$@"' snatchers-stack "$test_dir" "$stack_dir/mbStack.js" \
    --ledger "$test_dir/ledger" --mint "$payer" --faucet-port "$((MB_STACK_BASE_PORT + 2))" \
    --upgradeable-program "$program_id" "$artifact" "$payer" \
    >target/lifecycle-stack.log 2>&1 &
stack_pid=$!

rpc_ready() {
    curl --fail --silent --max-time 2 --header 'Content-Type: application/json' \
        --data '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$1" | grep -q '"result":"ok"'
}
for ((attempt = 0; attempt < 60; attempt++)); do
    if rpc_ready "$SNATCHERS_L1_RPC" && rpc_ready "$SNATCHERS_ER_RPC"; then
        node --test programs/snatchers/tests/lifecycle.cjs
        exit
    fi
    if ! kill -0 "$stack_pid" 2>/dev/null; then
        break
    fi
    sleep 1
done
tail -40 target/lifecycle-stack.log >&2
exit 1
