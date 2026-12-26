# GART Data & Asset Pipeline (`tools/gart-pipeline`)

Local ingestion pipeline that transforms raw GPX tracks, Google Takeout photos/videos, and Supernote handwritten exports into lightweight web-ready artifacts for Zola and Cloudflare R2.

## Directory Architecture

- **`tools/gart-pipeline/` (committed code + basemaps):** Pipeline scripts, `lib/`, and frozen US basemaps (`basemaps/`). Contains zero gitignored files or build outputs.
- **`data/gart/` (committed inputs vs. generated outputs):**
  - **Hand-edited source of truth:** `meta.toml`, `days/YYYY-MM-DD.toml`, `supernote-transcripts.md`, `takeout-metadata.json`, `reconstructed-manifest.json`
  - **`data/gart/generated/` (machine-generated, never hand-edit):** `chronicle.json`, `media-index.json`, `supernote-index.json` (committed so CI can run `zola build` without raw GPX/media)
- **`gart-local/` (gitignored):**
  - `gart-local/raw/` — Irreplaceable raw inputs (`gpx-recorded/`, `gpx-reconstructed/`, `media/`, `supernote-png/`, `plaintext-logs/`)
  - `gart-local/r2-out/` — Disposable, rebuildable R2 staging outputs (`photos/`, `videos/`, `notes/`)

## Prerequisites
- Node.js 18+ (`run-ts.mjs` bundles `.ts` scripts on the fly using the repo's `esbuild`)
- `zola` (static site generator)
- ImageMagick (`magick`) for responsive WebP/JPEG generation & Supernote transparent-ink conversion
- `ffmpeg` + `ffprobe` for 720p H.264 video transcoding & poster frames
- `rclone` (configured with remote `thedavis-r2`) for syncing processed media to Cloudflare R2

## Common Commands (from repo root)

- **Rebuild site with production R2 URLs:**
  ```sh
  npm run gart:rebuild
  ```
- **Local preview against un-uploaded disk media (`/gart-assets/media`):**
  ```sh
  npm run gart:dev
  python3 tools/serve-public.py 1111
  ```
- **Re-import Supernote pages after editing `data/gart/supernote-transcripts.md` or PNGs in `gart-local/raw/supernote-png/`:**
  ```sh
  npm run gart:supernote && npm run gart:rebuild
  ```
- **Process new raw photos/videos in `gart-local/raw/media/`:**
  ```sh
  npm run gart:media
  ```
- **Sync processed media (`gart-local/r2-out/`) to Cloudflare R2:**
  ```sh
  npm run gart:sync
  ```
