# Snatchers Creature Style Prompt

This fixed style prompt defines the unified visual language for all 12 original Snatchers creature species so every sprite reads as part of the same collectible vinyl-toy lineup on a top-down 32 px tile arena.

## Fixed Style Prompt

> Isometric-friendly front three-quarter view of a single original collectible vinyl-toy creature, `[SPECIES CONCEPT]`, centered on a flat solid `#00FF00` chroma background, thick clean dark-plum ink outlines (`#1C1524`), soft cel-shaded rendering with a warm top-left key light and subtle cool bottom-right bounce light, glossy round button eyes with crisp upper-left white catchlights, chunky chibi 1:1 head-to-body proportions with a readable bold silhouette at 48 px game scale, saturated candy-arcade palette, no text, no watermark, no ground cast shadow outside the silhouette, no resemblance to any existing franchise or meme character.

## Shared Visual Spec

| Property | Standard |
|---|---|
| Source artboard | 512 × 512 px |
| Normalized sprite output | 128 × 128 px RGBA PNG, transparent background |
| Safe padding | 8 px transparent margin (112 × 112 px active bounds, bottom-aligned to `y = 120`) |
| Outline ink | `#1C1524` (6–8 px at 512 px source → crisp ~1.5–2 px at 128 px) |
| Key highlight | Warm cream `#FFF8E7` at 25–45% opacity, upper-left |
| Rim / bounce shadow | Cool indigo-plum `#1C1524` at 14–22% opacity, lower-right |
| Eye language | `#1C1524` oval with bright white upper-left catchlight and smaller lower-right sparkle |
| Reference sheet | `assets/creatures/reference-sheet.png` (generated from normalized sprites + palette swatches) |

## Production Route Used

All 12 base species were made with a mix of an image model and hand drawing, following the style prompt and shared visual spec above. The final vector artwork is in `assets/creatures/svg/<species_key>.svg`. It is rasterized at 512 × 512 via `@resvg/resvg-js-cli` and passed through the scripted background-removal, autocrop, and 128 × 128 normalisation pipeline in `assets/pipeline/`.

The normalisation and packing pipeline also accepts raw opaque-background raster PNGs placed in `assets/creatures/raw/<species_key>.png`, so swapping in externally rendered rasters requires only re-running `node assets/pipeline/normalize.mjs && node assets/pipeline/pack-atlas.mjs`.
