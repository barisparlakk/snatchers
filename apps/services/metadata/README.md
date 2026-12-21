# Snatchers Creature NFT Metadata & Image Generator

Deterministic generator for all **192** Snatchers creature NFT visual variants (**12 species × 4 rarities × 4 mutations**) and Metaplex Core compatible off-chain metadata JSON.

## Architecture Decision: JSON per creature id, image per variant

- **Images are stored once per variant** at `images/<species-slug>-<rarity>-<mutation>.png` (192 total files).
  - Every cashed-out creature of the same `(speciesId, rarityId, mutationId)` shares the same deterministic 1024×1024 PNG.
  - Variant PNGs can be pre-rendered offline, verified visually on a single contact sheet, and served with long-lived immutable cache headers (`public, max-age=31536000, immutable`).
  - Cash-out minting never needs to render or upload PNGs on the hot path.
- **Metadata JSON is stored per creature id** at `creatures/<creatureId>.json`.
  - Every onchain `CreatureRec` has a unique `u64` `creatureId` and unique round provenance (`roomId`, `timesStolen`, `originalBuyer`).
  - Writing one small JSON document per `creatureId` that references its shared variant image preserves individual creature provenance in Metaplex Core wallets and marketplaces without duplicating image bytes.
  - Creature and room ids are always handled as `bigint` or canonical base-10 strings (never JS `number`) so `u64` values above `2^53 - 1` never lose precision.

## Modules

| File | Responsibility |
|---|---|
| `variants.ts` | Enumerates all 192 `(speciesId, rarityId, mutationId)` combinations from `packages/shared`, formats stable `<species-slug>-<rarity>-<mutation>` keys, parses keys back, and validates ids in `variantFor(...)`. |
| `renderImage.ts` | Renders deterministic 1024×1024 PNG cards from the normalized 128×128 art in `assets/creatures/normalized/` using exact 5× integer scaling (zero blur), depot-night background, rarity frames/effects, shader-matched Gold/Diamond/Rainbow mutations, and a notched shipping-tag plate. Also renders the 16×12 contact sheet. |
| `png.ts` | Dependency-free 8-bit PNG decoder and deterministic encoder (ported from `assets/pipeline/png-codec.mjs`). |
| `font.ts` | Self-contained 7×9 bold condensed bitmap glyph set for crisp integer-scaled text without native canvas or system font dependencies. |
| `metadata.ts` | Builds Metaplex Core compatible off-chain JSON (`name`, `description`, `image`, `external_url`, `attributes`, `properties.files`, `properties.category = "image"`). Optional provenance attributes are omitted when unknown and never invented. |
| `uri.ts` | Deterministic path and URL helpers (`images/<variant>.png`, `creatures/<creatureId>.json`) with configurable base URL. |
| `storage.ts` | `MetadataStorage` interface with `LocalStorage` (local directory writer) and `SupabaseStorage` (idempotent `upsert: true` uploads with explicit `contentType` and `cacheControl`, bucket configured via env). |
| `cli.ts` | CLI entry point for batch-rendering all 192 PNGs and the contact sheet locally. |

## CLI Usage

Build all 192 variant PNGs plus the contact sheet into a git-ignored directory (never contacts any external service):

```bash
pnpm -F services metadata:build --out apps/services/dist/metadata-out
```

Optional flags:

- `--out <dir>` — output directory for `images/<variant>.png` and `contact-sheet.png` (defaults to `apps/services/dist/metadata-out`).
- `--contact-sheet <path>` — write the contact sheet PNG to a custom path (e.g. outside the repo).
- `--tile-size <px>` — contact sheet tile size dividing `1024` (default `256`).

## Environment Variables (for future upload / server wiring)

| Variable | Default | Description |
|---|---|---|
| `METADATA_BASE_URL` | `https://snatchers.gg/metadata` | Public base URL prefixed to `images/<variant>.png` and `creatures/<creatureId>.json`. |
| `METADATA_SUPABASE_BUCKET` | `creature-metadata` | Supabase Storage bucket name used by `SupabaseStorage`. |
| `SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_URL` | — | Supabase project URL (required only when instantiating `SupabaseStorage` without an injected client). |
| `SUPABASE_SERVICE_ROLE_KEY` | — | Supabase service-role key for server-side uploads (never commit). |

## Tests & Typecheck

```bash
pnpm -F services exec vitest run --config metadata/vitest.config.ts
pnpm -F services exec tsc -p metadata/tsconfig.typecheck.json --noEmit
```
