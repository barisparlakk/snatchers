# Program tests

Build the SBF program and IDL with `pnpm build:program`, then run the LiteSVM tests with `pnpm test:program`. LiteSVM executes the built program and controls the slot clock for movement tests.

The lifecycle test runs six players through delegation, movement, and the final commit-and-undelegate instruction. It uses Node 24, `@coral-xyz/anchor@0.32.1`, `@solana/web3.js@1.98.4`, and a local MagicBlock stack with `@magicblock-labs/ephemeral-validator@2.0.3`. Set `NODE_PATH` to the directory containing these Node dependencies under `node_modules`, such as the S-SP1 install.

```sh
NODE_PATH=/path/to/node_modules bash programs/snatchers/tests/run-local-lifecycle.sh
```

The script starts and stops its own validators. Set `MB_STACK_BASE_PORT`, `MB_STACK_ER_PORT`, and `MB_STACK_PUBLIC_PORT` to free ports if the defaults are occupied. Leave each port's successor free for WebSocket connections and the base port plus two free for the faucet. The stack writes logs to `target/lifecycle-stack.log`. The local test verifies that the ER freezes the room and accepts its commit-and-undelegate intents. On the pinned stack, Agave 3.1.10 rejects the ER 2.0.3 settlement transactions with `failed to deserialize VersionedTransaction`. Set `SNATCHERS_REQUIRE_L1=1` to require L1 ownership restoration when testing a compatible local stack.

For the full settlement check against the deployed devnet program, use the matching local IDL and a funded wallet. If Config is absent, use the program upgrade authority wallet and set `SNATCHERS_E2E_CORE_COLLECTION` to the collection address. Config defaults the treasury to that wallet unless `SNATCHERS_E2E_TREASURY` is supplied. The program uses real round timing on devnet.

```sh
NODE_PATH=/path/to/node_modules SNATCHERS_E2E=devnet \
  node --test programs/snatchers/tests/lifecycle.cjs
```

The devnet test defaults to the EU rollup, MagicBlock's devnet L1 RPC, and `~/.config/solana/id.json`. Override them with `SNATCHERS_ER_RPC`, `SNATCHERS_ER_VALIDATOR`, `SNATCHERS_L1_RPC`, and `SNATCHERS_E2E_WALLET`.
