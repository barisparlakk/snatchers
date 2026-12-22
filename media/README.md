# Demo video

Everything needed to rebuild the 60–90 s demo video and the 15 s cut for X from gameplay clips.

```bash
node media/edit/render.mjs
```

That one command renders both cuts to `media/build/`: 1920×1080, 30 fps, H.264 and AAC, each with an
`.srt` and a contact sheet of every shot. It needs Node 24, ffmpeg, Google Chrome (or `CHROME_PATH`)
and the fonts from `pnpm install`. Both cuts take three to four minutes on a laptop.

| Option | What it does |
|---|---|
| `--cut demo` or `--cut x15` | Renders one cut only |
| `--variant market` | Adds the market listing shot and the line "Trade it." Use it only once `snatchers-market` is deployed. The default, `no-market`, has neither. |
| `--final` | Stops if a clip is missing. Use it for the video you publish. |
| `--music-gain -10` | Turns the music and effects down by that many dB, to leave room for a voice. The file name ends in `-quiet-music`. |

Clips go in `media/clips/<name>.mp4`. A missing clip is replaced by a stand-in marked PLACEHOLDER, and
the output's file name ends in `-PLACEHOLDER`. Clips and renders are git-ignored.

## Files

| Path | What it is |
|---|---|
| `edit/timeline.json` | The whole edit: clips, in and out points, captions, transitions, sounds, music sections |
| `edit/render.mjs` | Reads the timeline and drives Chrome and ffmpeg |
| `edit/cards/` | Title, stack and end cards, captions, latency overlay. Colours come from `apps/web/app/tokens.css`. |
| `film/` | Plays and films live rounds, and cuts clips |
| `music/soundtrack.mjs` | The music, composed for this edit |
| `music/synth.mjs`, `music/sounds.mjs` | The instruments, and the game's own sound effects |

The usual ffmpeg build has no `drawtext` or `subtitles` filter, so all text is drawn in Chrome.

## Changing the edit

- `in` and `out` are seconds in the clip. A shot lasts `out - in`.
- The music runs at 96 bpm, so a bar is 2.5 s. Keep shot lengths at a multiple of 2.5 s and every cut
  lands on a downbeat. The script warns when a cut is off the beat.
- `captions` and `sounds` are timed from the start of their shot. When an event comes earlier or later
  in the real clip, move `in` and `out` by the same amount and the caption and sound still fit.
- `crop: [x, y, size]` moves in closer. The values are fractions of the clip: `[0.25, 0.2, 0.5]` shows
  half its width and height, starting 25% from the left and 20% from the top.
- `transition` is `cut` (the default), `dissolve`, `door-open` or `door-close`.
- `music` names a section: `title`, `belt`, `groove`, `alarm`, `hit`, `stalk`, `build`, `drop`, `ride`,
  `payoff` or `outro`. The music is composed again for the new edit on every render.
- The script refuses captions that overlap, leave the safe area or are too short to read, clips that are
  too short, and a cut outside its length limits.

## Narration

Voice lines are optional. Put them in `media/narration/01.mp3` to `07.mp3`: `narration` on a shot in
`timeline.json` names the line that starts with it, one for each of the beats 1 to 7. The music steps
back under each line, and lines that don't exist are left out. A line that runs into the next one stops
the render. Voice files are git-ignored.

## Filming

`film/` plays real rounds on the live site with key presses and films them through Chrome's screencast.
It needs `pnpm build`, and its own install: `pnpm install --ignore-workspace` in `media/film`.

| Command | What it films |
|---|---|
| `FILM_STATE_DIR=<folder outside the repo> node media/film/round.ts <take>` | One whole round and the cash-out |
| `node media/film/duo.ts <take>` | One room in two browsers, for the split screen |
| `node media/film/pages.ts <take> <url> [zoom]` | A page that stands still, such as an explorer page |
| `node media/film/cut.mjs <take> <clip> <start> <seconds>` | Nothing: cuts a clip out of a take |
| `media/film/sheet.sh <take> <start> <seconds> <per second> <out.png>` | Nothing: makes stills to choose from |

Takes land in `media/takes/` with a log of every event and its epoch time. A round takes one payout from
the shared faucet. Film with nothing else running: a busy machine makes the player overshoot.

## Latency overlay

Shot 6 shows p50 and p95 when `media/edit/latency.json` exists, and nothing when it doesn't. Write the
file from a real measurement, never by hand:

```json
{ "p50Ms": 0, "p95Ms": 0, "samples": 0, "route": "Turkey to the EU rollup", "measuredAt": "2026-12-22" }
```

The numbers are the time from sending a move until its new position arrives. `route` is shown on screen
as "Move sent to move shown, Turkey to the EU rollup".

## Shot list

For every clip:

- **1920×1080, 30 or 60 fps, constant frame rate**, H.264 at crf 16 or better. No sound needed.
- **Browser window 1280×720 at device scale 1.5.** That is still 1920×1080 pixels, but the HUD is half as
  big again, which is what makes it readable on a phone.
- **Real time, no speed changes.** The video talks about latency, so nothing is sped up. Cut instead.
- **The live game, not `?mock=1` or `/dev` pages.** No pointer on screen unless it is clicking something.
- **One second of spare footage at both ends.** The edit starts reading at 1.0 s.
- **Keep the action in the middle.** Captions cover the band from about 75% to 90% of the height.

"Event at" is where the edit expects the moment inside the clip.

| Beat | Clip | Length | What it must show | Event at | Framing |
|---|---|---|---|---|---|
| 1 | `legendary` | 7 s | A legendary creature spawns: gold beam, banner, tag with its price | Spawn at 1.9 s | Belt centre in the middle of the frame, no other pop-ups |
| 2 | `buy` | 7 s | The player walks up to the belt, buys a creature and carries it to their door | Purchase at 1.9 s | Player centred, belt and own door both visible at some point |
| 2 | `coins` | 7 s | The creature lands on a pedestal, then the cash tag counts up | Placed at 1.6 s | Own base centred, cash tag top left visible |
| 3 | `robbed` | 4.5 s | Red frame and "You're being robbed" as a rival grabs a creature | Alarm at 1.1 s | Own base with the thief in it |
| 3 | `chase` | 7 s | The player runs after the thief carrying the creature | none | Both of them in frame most of the time |
| 3 | `tagged` | 4.5 s | The tag lands: TAGGED! stamp, thief stunned, creature goes back | Tag at 1.1 s | Stamp near the middle. The player is the one tagging. |
| 4 | `lock` | 7 s | The player waits outside a rival's base while its LOCKED timer runs out | Reaches 0 at 4.75 s | Door and timer centred, player beside them. Try `crop`. |
| 4 | `raid` | 7 s | The player runs in and takes a creature off a pedestal | Grab at 3.5 s | Rival's base centred |
| 4 | `runhome` | 7 s | The player carries it across the yard and stops short of their own line | none | Player centred, own base coming into view |
| 5 | `stolen` | 7 s | The player crosses their line and "Stolen! View on Solana" appears | Crossing at 1.0 s | Same take as `runhome` if possible, so the cut is invisible |
| 5 | `explorer` | 7 s | Solana Explorer with the transaction that commits this steal: success, slot, program | Page loaded from 0 s | Browser zoom 150%, or `crop` to the overview table |
| 6 | `roomA`, `roomB` | 14.5 s each | One room with all six seats taken and everyone moving, recorded in two browsers at once | Start both at the same moment | Only the middle half of the width is used. Both players near each other shows the sync best. |
| 7 | `results` | 4.5 s | The bell has rung: the ranking, with the player's creatures | Ranking visible from 1.0 s | Ranking centred, `crop` if it is small |
| 7 | `cashout` | 7 s | "Cash out as NFT" is clicked, then "NFT minted. View on Solana" | Confirmed at 4.2 s | Creature row centred. Cut the wait if it is long. |
| 7 | `nft` | 7 s | The same creature as an NFT in Phantom, or its asset page on Solana Explorer | Loaded from 0 s | Picture and name large |
| 7 | `market` | 7 s | Only for `--variant market`: the same creature listed on `/market` | Listing visible from 1.0 s | Listing centred |

The market variant uses only 2.5 s of `cashout`, so its confirmation has to come at 2.6 s there.
The 15 s cut reuses `legendary`, `coins`, `tagged`, `raid` and `stolen`. It needs no clips of its own.

Beats 4 and 5 have to be the same steal: the creature that is grabbed, carried, deposited and shown on
Explorer is one creature and one transaction. Beat 7 works best with that creature too.

VRF can't be seeded. About 3% of spawns are legendary, so expect roughly three in a full round. A
legendary Quackazoid is one spawn in 3,300, so any legendary will do for the first shot. Record whole
rounds and pick the moments afterwards.

## What the video must not say

- Nothing about privacy or hidden information.
- Nothing about trading unless the market program is live.
- No numbers that were not measured.

## Rights

The music is original and synthesised by `music/soundtrack.mjs`. The sound effects follow the game's own
recipes in `apps/web/game/audio/sfx.ts`. There are no samples or third-party tracks. Both fonts are
under the SIL Open Font License (see `assets/LICENSES.md`).
