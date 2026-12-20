# Snatchers — Demo and Submission

## 1. What a judge must experience (solo, fresh browser)

| Time | What happens | Built by |
|---|---|---|
| 0:00 | Lands on the site, reads the one-liner, clicks **Play as guest** | B-33, S-22 |
| 0:05 | In a room with 3–5 bots, no wallet pop-up; 15 s tutorial | S-22, B-16, B-20 |
| 0:30 | Buys a first creature, carries it home, income starts | B-09 |
| ≤1:30 | A bot raids their base: red alert, thief arrow; they chase and **tag** it | B-15, B-16, B-12 |
| ~2:00 | A legendary spawn: gold beam, everyone rushes the belt | S-11, B-19 |
| ~3:00 | They raid a bot whose lock just dropped, carry the creature home: **"Stolen! View on Solana"** → explorer shows the commit | S-13, B-12 |
| 5:00 | Bell, results, ranking | S-10, B-32 |
| 5:30 | Cashes out the stolen creature → Core NFT on devnet, link to explorer | S-17, B-17 |

If any row fails on a fresh browser, we're not at G6.

## 2. Video script (60–90 s)

| Sec | Shot | Caption / VO |
|---|---|---|
| 0–5 | Close on a legendary Quackazoid spawning, gold beam | "Every creature on this belt is rolled by VRF." |
| 5–15 | Player buys it, carries it home, coins start ticking | "Park it on a pedestal. It earns every second." |
| 15–25 | Red flash, a rival grabs it, chase, **TAGGED!** | "Everyone can steal it. Catch the thief and it snaps back." |
| 25–40 | Lock ring on a rival's door hits 0 → raid → cross own line | "Time your raid when their lock drops…" |
| 40–50 | "Stolen! View on Solana" → explorer page with the commit | "…cross your line and ownership flips onchain." |
| 50–62 | Split-screen: 6 players moving, latency overlay p50/p95 | "Real-time on MagicBlock Ephemeral Rollups. No wallet pop-ups." |
| 62–75 | Results → cash out → NFT in Phantom → listed on market | "Keep what you snatched. Trade it. It's yours." |
| 75–85 | Stack slide: ER · VRF · Crank · Session Keys · Magic Actions (· PER if shipped) + URL | "Snatchers. If you carry it home, it's yours." |

Record from a scripted demo room (fixed bot seed) so the beats happen on cue; keep one
unscripted take as backup proof.

## 3. Submission checklist

- [ ] Live URL works on a fresh browser (desktop + phone)
- [ ] Program id + verified build on devnet
- [ ] README (S-27): pitch, MagicBlock usage table with code links, architecture diagram, measured latency
- [ ] Explorer links: a steal commit, a cash-out mint, a crank tick, a VRF callback
- [ ] Devnet logs bundle (`docs/devnet-logs.md`)
- [ ] 60–90 s video + 15 s cut for X
- [ ] Repo public, licences for every asset in `assets/LICENSES.md`
- [ ] No privacy claim unless S-20 shipped option A or B
- [ ] No AI attribution anywhere in the repo or commits
- [ ] Submission form filed; X thread posted tagging MagicBlock
- [ ] Bots + faucet + treasury monitored through the judging window

## 4. Judging-window runbook

- Treasury balance alert threshold set; top it up before judging starts.
- Bot runner auto-restart verified (B-23).
- Pin a "known issues" note in the README rather than hiding bugs.
- One of us watches the dashboards (B-25) during judging.
