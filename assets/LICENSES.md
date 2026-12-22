# Asset Licenses

Every external asset used in Snatchers is listed here with its source and license.

## Maps & Tiles

| Asset | File(s) in repo | Author / Source | License | Notes |
|---|---|---|---|---|
| Topdown Shooter Pack (`tilesheet_complete.png`) | `assets/maps/kenney_topdown_32.png` | Kenney Vleugels — [kenney.nl/assets/top-down-shooter](https://kenney.nl/assets/top-down-shooter) | [CC0 1.0 Universal (Public Domain)](https://creativecommons.org/publicdomain/zero/1.0/) | Downsampled 50% from 1728×1280 (64×64 tiles) to 864×640 (32×32 tiles, 27×20 grid) to match the 32 px arena tile size. |

## Fonts

| Font | Package | Author / Source | License | Notes |
|---|---|---|---|---|
| Big Shoulders (variable) | `@fontsource-variable/big-shoulders` | Patric King / [Google Fonts](https://fonts.google.com/specimen/Big+Shoulders) via Fontsource | [SIL Open Font License 1.1](https://openfontlicense.org) | Display face: headings, numbers, tag prices. Self-hosted, bundled at build. |
| Atkinson Hyperlegible Next (variable) | `@fontsource-variable/atkinson-hyperlegible-next` | Braille Institute / [Google Fonts](https://fonts.google.com/specimen/Atkinson+Hyperlegible+Next) via Fontsource | [SIL Open Font License 1.1](https://openfontlicense.org) | UI and body text. Self-hosted, bundled at build. |

## Creatures & Build Tooling

| Asset / Tool | File(s) in repo | Author / Source | License | Notes |
|---|---|---|---|---|
| 12 Original Snatchers Creature Sprites | `assets/creatures/svg/*.svg`, `assets/creatures/normalized/*.png`, `assets/creatures/creatures.png`, `assets/creatures/creatures.json`, `apps/web/public/creatures/*` | Snatchers Team (Original) | Project License (Original Work) | Original designs made with a mix of an image model and hand drawing. The vector sprites are rasterized at 512×512 and normalized to 128×128 RGBA PNGs + 512×384 Phaser atlas. See `assets/creatures/ORIGINALITY.md`. |
| `@resvg/resvg-js-cli` (build-time rasterizer) | Invoked by `assets/pipeline/rasterize-svg.mjs` | Yisibl / resvg (`github.com/yisibl/resvg-js`) | MIT / Apache-2.0 | Free local SVG-to-PNG rasterizer used only at build time; not bundled in runtime output. |

## Audio

| Asset | File(s) in repo | Author / Source | License | Notes |
|---|---|---|---|---|
| Synthesized SFX & Night-Shift Music | `apps/web/game/audio/engine.ts`, `apps/web/game/audio/sfx.ts`, `apps/web/game/audio/music.ts` | Snatchers Team (Original) | Project License (Original Work) | All sound effects and generative background music are synthesized at runtime using the browser Web Audio API (oscillators, procedural noise buffers, envelopes, and filters). No audio files or third-party sample packs are downloaded or bundled, so no external audio licenses apply. |
