# Delegation pack (T3 Code)

Every task in `docs/TASKS_BARIS.md` and `docs/TASKS_SELIM.md` has a self-contained worker brief here,
written for T3 Code's `delegate_task`, where a child agent starts with no parent history in its own
git worktree.

```
delegation/
├─ baris/LEAD.md     # paste into Barış's lead agent
├─ baris/B-xx.md     # one brief per task
├─ selim/LEAD.md     # paste into Selim's lead agent
└─ selim/S-xx.md
```

## How to run

1. Commit the whole repo skeleton (`README.md`, `docs/`, `delegation/`) to `main` first: worktrees branch from HEAD,
   so workers can only read briefs that are committed.
2. Selim runs `S-01` first (monorepo scaffold). Everything else depends on it.
3. Each of you opens T3 Code at the repo root and pastes your `LEAD.md`.
4. The lead delegates ready tasks as: *"Read `delegation/<lane>/<ID>.md` and complete it exactly."*
5. Leads stop at every gate (G0 … G7 in `docs/PIPELINE.md`) so you two can demo it together.

## Why the briefs look like this

- **No shared history:** each brief repeats the pitch and lists exactly which docs to read.
- **Contracts live in files:** `game-config.json`, the map export, the IDL/error enum and the SDK API are the only
  places the lanes meet. Workers may not change them without the lead asking you.
- **Scopes don't overlap** inside a wave, so parallel worktrees merge cleanly.
- **Cross-vendor review:** program code is reviewed by a read-only child from a different vendor before merging.
