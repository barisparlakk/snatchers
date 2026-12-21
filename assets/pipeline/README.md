# Creature Sprite Pipeline

Deterministic build pipeline that turns the 12 species listed in `packages/shared/game-config.json` into normalized 128 × 128 RGBA PNGs, a single 512 × 384 Phaser sprite sheet + JSON Hash atlas, and a visual reference sheet.

## Full Rebuild

```bash
node assets/pipeline/build-creatures.mjs
```

Steps executed:

1. **`rasterize-svg.mjs`** — Rasterizes `assets/creatures/svg/<species_key>.svg` at 512 × 512 PNG into `assets/creatures/raw/<species_key>.png` via `@resvg/resvg-js-cli`.
2. **`normalize.mjs`** — Runs border flood-fill background removal (when opaque corners are present), tight alpha autocrop, and area-averaged downsampling onto a 128 × 128 RGBA canvas (8 px safe margin, bottom-aligned at `y = 120`), writing `assets/creatures/normalized/<species_key>.png`.
3. **`pack-atlas.mjs`** — Packs the 12 normalized sprites (ordered by `species.id` 0..11) into:
   - `assets/creatures/creatures.png` (512 × 384, 4 × 3 grid)
   - `assets/creatures/creatures.json` (Phaser 3 JSON Hash atlas keyed by `species.key`, plus `meta.speciesById` lookup)
   - `assets/creatures/reference-sheet.png` (framed specimen sheet + shared style palette swatches)
   - Static web mirror in `apps/web/public/creatures/creatures.{png,json}`

## Re-normalizing Custom Raw PNGs

If you drop externally rendered PNGs (opaque backdrop or transparent) into `assets/creatures/raw/<species_key>.png`, skip the SVG step:

```bash
node assets/pipeline/build-creatures.mjs --skip-rasterize
```
