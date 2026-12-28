# GART — Great American Road Trip (`applications/gart`)

Self-contained hypermedia chronicle, frontend scripts, data, and local ingestion pipeline for `/gart` (Zola + Cloudflare R2).

## Directory Architecture

- **Inside `applications/gart/`:**
  - `src/` — TypeScript Web Components & UI modules (`esbuild` → `static/gart-assets/js/gart.js`)
  - `pipeline/` — Committed GPX/media/Supernote ingestion scripts, `lib/`, and frozen US basemaps (`basemaps/`)
  - `data/` — Committed inputs vs. generated outputs:
    - **Hand-edited source of truth (never overwritten):** `meta.toml`, `days/YYYY-MM-DD.toml`, `supernote-transcripts.md`, `takeout-metadata.json`, `reconstructed-manifest.json`
    - **`data/generated/` (machine-generated, never hand-edit):** `chronicle.json`, `media-index.json`, `supernote-index.json` (committed so GitHub Actions can run `zola build` without raw GPX/media)
  - `local/` **(gitignored):**
    - `local/raw/` — Irreplaceable raw inputs (`gpx-recorded/`, `gpx-reconstructed/`, `media/`, `supernote-png/`, `plaintext-logs/`) — **keep backups of this folder**
    - `local/r2-out/` — Disposable, rebuildable R2 staging outputs (`photos/`, `videos/`, `notes/`) synced to `https://media.thedav.is/gart`
- **Zola site integration (committed):**
  - `content/gart.md` — Zola page entry & Open Graph / meta description
  - `templates/gart.html` — Single-page Zola template (progressive enhancement + `noscript`-safe)
  - `templates/partials/gart-map.svg` — Generated Albers Equal-Area Conic US SVG atlas
  - `static/gart-assets/` — CSS (`css/gart.css`, default theme `linen`), self-hosted `.woff2` fonts, JS bundle, OG image, and route/detail JSONs
  - `static/gart-sw.js` — Production-only offline Service Worker (scoped to `/gart`)

## Why `/gart` Has No Trailing Slash

GitHub Pages serves `public/gart.html` at `/gart` with `200 OK` only when **no `public/gart/` directory exists**. To preserve that:
- Static assets live in `static/gart-assets/` (not `static/gart/`).
- `npm run postbuild:gart` moves `public/gart/index.html` → `public/gart.html` and removes the empty `public/gart/` directory (run automatically by `pnpm run build`, `gart:rebuild`, `gart:dev`, and GitHub Actions).
- `/gart/` redirects to `/gart` via Cloudflare Redirect Rule (with a fallback in `themes/cork-board/templates/404.html`).
- Local preview uses `python3 tools/serve-public.py 1111` (which mirrors GitHub Pages' extensionless `.html` resolution).

## Prerequisites
- Node.js 18+ (`run-ts.mjs` bundles `.ts` scripts on the fly via `esbuild`, so `npm run gart:*` works under nvm Node 22 as well as Node 24+)
- `zola` (static site generator)
- ImageMagick (`magick`) for responsive WebP/JPEG variants & Supernote transparent-ink conversion
- `ffmpeg` + `ffprobe` for 720p H.264 video transcoding & poster frames
- `rclone` (configured with remote `thedavis-r2` → bucket `thedavis-media`) for syncing to Cloudflare R2

## Common Maintenance Tasks (from repo root)

### Rebuild site (production R2 URLs)
```sh
npm run gart:rebuild
```

### Local preview against un-uploaded disk media (`/gart-assets/media`)
Overrides `media_base_url` via `GART_MEDIA_BASE_URL` without modifying `applications/gart/data/meta.toml`:
```sh
npm run gart:dev
python3 tools/serve-public.py 1111
```

### Add new photos or videos later
1. Drop new raw files into `applications/gart/local/raw/media/` (existing processed files are skipped via mtime check).
2. Optional: add captions in `applications/gart/data/days/YYYY-MM-DD.toml` under `[media_captions]`.
3. Process, rebuild, and sync only the newly created files to R2:
   ```sh
   npm run gart:media && npm run gart:rebuild && npm run gart:sync
   ```

### Fix a photo caption or hide a photo (no R2 re-upload needed)
Captions are baked into HTML at build time; R2 files are EXIF-stripped.
- Add `[media_captions]` or `exclude_media = ["FILENAME.jpg"]` in `applications/gart/data/days/YYYY-MM-DD.toml`, then run `npm run gart:rebuild`.
- Or edit `applications/gart/data/takeout-metadata.json` directly, then run `npm run gart:media && npm run gart:rebuild`.

### Redact or edit a Supernote page (or `GART_Introduction.png`)
1. Edit the source PNG in `applications/gart/local/raw/supernote-png/`:
   - Pure black (`#000000`) renders as a solid ink redaction bar.
   - Pure white (`#FFFFFF`) becomes transparent blank paper.
   - `GART_Introduction.png` is automatically cropped (`1404×970+0+0`) into `notes/gart-intro.png`.
2. Update the matching transcript in `applications/gart/data/supernote-transcripts.md` (or `applications/gart/data/meta.toml` for the intro) using `` `[REDACTED]` `` for redacted spans.
3. Reconvert, rebuild, and upload changed PNGs to R2:
   ```sh
   npm run gart:supernote && npm run gart:rebuild && npm run gart:sync
   ```

### Adjust a reconstructed or car/transit GPX segment
1. Place the GPX in `applications/gart/local/raw/gpx-reconstructed/`.
2. Add or update its entry in `applications/gart/data/reconstructed-manifest.json` (supports `source: "reconstructed" | "transit"`, `clip_start`, `clip_end`, `clip_recorded_file`, `order`, `start_time`).
3. Run `npm run gart:rebuild`.

### Add or preview a new color theme
Default theme is `linen` (`data-palette="linen"` on `<html>`). To test a new palette, add an `html[data-palette="<name>"] { ... }` token override block in `static/gart-assets/css/gart.css` and open `/gart?palette=<name>`.
