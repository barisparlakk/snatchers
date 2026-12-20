# S-SP1 — Spike: ER movement latency + slot time

> Worker brief for T3 Code `delegate_task`. Spawn with `isolation: "worktree"`. The worker gets only this file — no parent history.

| | |
|---|---|
| Lane | Mehmet Selim Suna |
| Phase | P0 |
| Suggested agent | claude |
| Start only when merged on `main` | `S-02` (Selim) |

## Context (you start with none)

You are a worker on **Snatchers**, a real-time multiplayer base-raiding game on Solana built on MagicBlock Ephemeral Rollups for the MagicBlock Solana Blitz v11 hackathon. Players buy creatures off a conveyor, park them on pedestals that earn income, and steal rivals' creatures; ownership flips onchain when a thief crosses their own base line.

Read these first, in order. They are the contract; if code on `main` disagrees with them, stop and ask the parent.

1. `README.md`
2. `docs/ARCHITECTURE.md`
3. `docs/REFERENCE.md`

## Goal

- Tiny program in `spikes/sp1/`: one delegated `Pos{x,y}` account per client, `move(x,y)` ix.
- Script with 2–3 clients sending `move` at 10 Hz for 2 min via session keys; others subscribe via websocket.
- Measure send→echo latency p50/p95/p99, failure rate, and the ER slot time (slots per second).

## Only touch

- `spikes/sp1/`
- `docs/spikes/S-SP1.md`

Need to change anything else? Ask the parent first.

## Never change without the parent's OK

- `packages/shared/game-config.json` and its schema (owned by B-03 / B-13)
- the collision bitmap / `packages/shared/map/arena.json` (owned by B-02)
- instruction signatures, account layouts and the order of the error enum in `programs/snatchers` (IDL — owned by Selim's lane)
- the public API of `packages/sdk` (owned by S-07)
- anything under `docs/` except the file your task names

## Done when

- [ ] `docs/spikes/S-SP1.md` with numbers, method, and a recommended max_step and rate limit for `move`
- [ ] `pnpm build`, `pnpm lint` and `pnpm test` pass in your worktree

## Hand back

- Commit on your worktree branch with messages like `feat(S-SP1): <summary>` (`test(...)`, `fix(...)`, `docs(...)` as fitting).
- No `Co-Authored-By`, no "Generated with", no mention of AI or agents in commits, code, comments or docs.
- Final message to the parent: files changed, commands you ran with their results, open questions, and any place where you had to deviate from the docs.
- Hit an ambiguity that would change a contract file or another lane's code? Ask the parent instead of guessing.
