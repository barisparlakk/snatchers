# MagicBlock Reference Templates

Unmodified copies of the 7 official MagicBlock reference templates used as pattern references for Snatchers, each bundled with its upstream `LICENSE` (MIT).

Do not edit files inside these subdirectories; treat them as read-only upstream snapshots. See [`docs/REFERENCE.md`](../docs/REFERENCE.md) for version compatibility notes, build results against the Snatchers toolchain (`anchor-lang 1.2.2` / Rust `1.89.0`), and pattern-by-pattern citations.

## Sources

All 7 templates were copied verbatim from [`magicblock-labs/magicblock-examples`](https://github.com/magicblock-labs/magicblock-examples) at commit `788f335995f744d69cb31c773ce261b9649957a4`.

| Local Directory | Pattern | Upstream Repo & Path | Commit SHA | License |
| --- | --- | --- | --- | --- |
| [`crank-counter/`](./crank-counter/) | Crank Counter (Hydra scheduled tasks) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/crank-counter | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |
| [`session-keys/`](./session-keys/) | Session Keys (scoped temporary signer) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/session-keys | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |
| [`magic-actions/`](./magic-actions/) | Magic Actions (post-commit L1 actions) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/magic-actions | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |
| [`gachapon/`](./gachapon/) | Gachapon (Metaplex Core NFT mint + VRF) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/gachapon-example | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |
| [`gasless-starter/`](./gasless-starter/) | Gasless Starter (Payments API + free ER txs) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/gasless-starter | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |
| [`rock-paper-scissor/`](./rock-paper-scissor/) | Rock Paper Scissor (PER / TEE access control) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/rock-paper-scissor | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |
| [`sealed-auction/`](./sealed-auction/) | Sealed Auction (PER + SPL sealed bids) | https://github.com/magicblock-labs/magicblock-examples/tree/788f335995f744d69cb31c773ce261b9649957a4/sealed-auction | `788f335995f744d69cb31c773ce261b9649957a4` | MIT |

## Notes

- No `node_modules/`, `target/`, build artifacts, `.env`, or keypair files are included.
- One upstream file is missing: `gachapon/app/next-env.d.ts`. The root `.gitignore` ignores `next-env.d.ts` (Next.js regenerates it on build), so it cannot be committed here. Every other upstream file matches the upstream blob hashes.
- Upstream `tests-magicsvm-rs/Cargo.toml` in each template references `test-utils/rust` from the parent `magicblock-examples` monorepo (not copied here); program builds (`anchor build`) only compile `programs/*` and do not depend on `test-utils`.
