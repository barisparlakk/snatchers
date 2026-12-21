# Program tests

Build the SBF program and IDL with `pnpm build:program`, then run the LiteSVM tests with `pnpm test:program`. LiteSVM executes the built program and controls the slot and wall clocks. The settlement tests use a rejecting CPI fixture at the MagicBlock program address to verify batch validation and replay. They model successful L1 returns by changing account ownership and clearing the room delegation flag. The lifecycle test exercises the actual delegation and undelegation programs.

The lifecycle test runs six players through delegation, movement, and batched settlement. It uses Node 24, `@coral-xyz/anchor@0.32.1`, `@solana/web3.js@1.98.4`, and a local MagicBlock stack with `@magicblock-labs/ephemeral-validator@2.0.3`. Set `NODE_PATH` to the directory containing these Node dependencies under `node_modules`, such as the S-SP1 install.

```sh
NODE_PATH=/path/to/node_modules bash programs/snatchers/tests/run-local-lifecycle.sh
```

Rooms run only on MagicBlock's public devnet validators. For the local rollup, build the program with `pnpm build:program -- --features local-validator`, and never deploy that build: the local validator's keypair is public.

The script starts and stops its own validators. Set `MB_STACK_BASE_PORT`, `MB_STACK_ER_PORT`, and `MB_STACK_PUBLIC_PORT` to free ports if the defaults are occupied. Leave each port's successor free for WebSocket connections and the base port plus two free for the faucet. The stack writes logs to `target/lifecycle-stack.log`. The local test verifies that the ER freezes the room and accepts its commit-and-undelegate intents. On the pinned stack, Agave 3.1.10 rejects the ER 2.0.3 settlement transactions with `failed to deserialize VersionedTransaction`. Set `SNATCHERS_REQUIRE_L1=1` to require L1 ownership restoration when testing a compatible local stack.

For the full settlement check against the deployed devnet program, use the matching local IDL and a funded wallet. If Config is absent, use the program upgrade authority wallet and set `SNATCHERS_E2E_CORE_COLLECTION` to the collection address. Config defaults the treasury to that wallet unless `SNATCHERS_E2E_TREASURY` is supplied. The program uses real round timing on devnet.

```sh
NODE_PATH=/path/to/node_modules SNATCHERS_E2E=devnet \
  node --test programs/snatchers/tests/lifecycle.cjs
```

The devnet test defaults to the EU rollup, MagicBlock's devnet L1 RPC, and `~/.config/solana/id.json`. Override them with `SNATCHERS_ER_RPC`, `SNATCHERS_ER_VALIDATOR`, `SNATCHERS_L1_RPC`, and `SNATCHERS_E2E_WALLET`.

## Settlement and lobby recovery

- `end_round()` freezes a round in `Settling` once it reaches its ER end slot.
- `settle_round(player_mask, base_mask)` queues up to two writable seat accounts on the ER. Supply them by ascending seat index, with player before base when both bits are selected. Use both masks set to zero and the writable room as the only remaining account to return the room on its own. Poll account ownership on L1 and retry only accounts still owned by the delegation program. Seat batches can be retried after the room returns to L1.
- Once the room and every delegated seat account return, call `finalize_room()` on L1 with all delegated seat accounts in the same order, read-only. This changes `Settling` to `Ended`.
- The first successful delegation seals the roster and starts a 120-second window to start the round. The timeout uses the Unix clock because L1 and the ER have independent slot counts. After the deadline, anyone can use `abort_room(player_mask, base_mask)` on the ER with the same batch format to recover an unstarted lobby. Use the recorded delegation masks for partially delegated rooms. After all delegated accounts return, anyone can call `finalize_room()` on L1 to close the lobby and refund room rent to its creator.

## ER crank and VRF

- The VRF account group is the writable default ephemeral oracle queue (`5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc`), writable requester PDA (`["identity"]` under Snatchers), VRF program, SlotHashes sysvar, and System program, in that order. The requester PDA signs both the identity and payer metas on the fee-exempt ER queue.
- `start_round()` takes the creator signer and writable room. Append the VRF group as remaining accounts to pre-roll in the start transaction. If the group is omitted, the first tick with VRF accounts requests the pre-roll.
- `schedule_crank()` takes the creator signer, writable room, writable Hydra crank PDA, writable `MAGIC_ACCOUNT_VAULT_ID`, Magic program, and the Hydra **ephemeral** program (`eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf`). Call it on the ER immediately after starting. Derive the crank as `["crank", room, [0; 32]]` under the Hydra ephemeral program. The delegated Room PDA pays the temporary rent from its existing lamports and receives the refund on cancel. The schedule ticks at `round(1000 / ms_per_slot)` slots with zero priority tip.
- `crank_tick()` takes the writable room and all occupied seat accounts as writable remaining accounts, player then base by ascending seat. Hydra appends its four accounts (crank, vault, Magic program, Hydra program) and the VRF group. If Hydra scheduling is unavailable, call the same instruction from a keeper about once per second with the seat accounts and VRF group. Both routes are permissionless. Include the Hydra group before the VRF group when driving the final tick of a scheduled room.
- `end_round()` takes any payer signer, writable room, and the same writable seat accounts. For a scheduled room, append the Hydra group for cancellation. Either route settles income through the end slot, changes the room to `Settling`, and cancels an active crank before any room release.
- `vrf_callback(randomness)` takes the scoped VRF signer PDA (`["identity", snatchers_program_id]` under the VRF program) and the writable room. A room accepts one fulfillment per outstanding request. With no available roll the belt waits.

The LiteSVM tests run the keeper path without either MagicBlock program and model the VRF callback signature separately. New room accounts hold five conveyor items. A room created under the smaller pre-crank layout can hold four items with the new income fields.

## Live steal and cash-out

`live-steal.mjs` plays one round on devnet through the SDK: lock, buy, place, insure, steal with a session key, deposit, bell, settlement and an NFT cash-out. It prints every transaction and the movement latency.

```sh
pnpm -F shared build && pnpm -F sdk build && pnpm -F bots build
node programs/snatchers/tests/live-steal.mjs
```

It needs a funded devnet wallet, costs about 0.05 SOL and takes about 6 minutes.
