# S-SP4 — Spike: mid-session commit + Magic Action Core mint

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

- In `spikes/sp4/`: commit one delegated account mid-session (no undelegate) and show the change on devnet explorer.
- Then commit+undelegate with a Magic Action that mints a Metaplex Core asset to a wallet.

## Only touch

- `spikes/sp4/`
- `docs/spikes/S-SP4.md`

Need to change anything else? Ask the parent first.

## Never change without the parent's OK

- `packages/shared/game-config.json` and its schema (owned by B-03 / B-13)
- the collision bitmap / `packages/shared/map/arena.json` (owned by B-02)
- instruction signatures, account layouts and the order of the error enum in `programs/snatchers` (IDL — owned by Selim's lane)
- the public API of `packages/sdk` (owned by S-07)
- anything under `docs/` except the file your task names

## Done when

- [ ] `docs/spikes/S-SP4.md` with explorer links, commit latency, and the code pattern
- [ ] `pnpm build`, `pnpm lint` and `pnpm test` pass in your worktree

## Hand back

- Commit on your worktree branch with messages like `feat(S-SP4): <summary>` (`test(...)`, `fix(...)`, `docs(...)` as fitting).
- No `Co-Authored-By`, no "Generated with", no mention of AI or agents in commits, code, comments or docs.
- Final message to the parent: files changed, commands you ran with their results, open questions, and any place where you had to deviate from the docs.
- Hit an ambiguity that would change a contract file or another lane's code? Ask the parent instead of guessing.
