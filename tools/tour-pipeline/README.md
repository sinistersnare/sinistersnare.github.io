# Tour Data & Asset Pipeline (`tools/tour-pipeline`)

Local-only Node 24+ (native TypeScript) ingestion pipeline that transforms raw tour exports stored **outside** this git repository into lightweight, web-ready artifacts committed to Zola.

No raw `.gpx`/`.tcx`, full-resolution RAW/JPG photos, or raw Supernote files ever need to be committed to git.

## Prerequisites
- Node.js 24+ (native TypeScript execution)
- ImageMagick (`magick`) for responsive WebP/JPEG generation & Supernote transparent-ink conversion
- `ffmpeg` + `ffprobe` (only required if you include voice memo audio blocks)

## 1. Tracing the Missing Early Weeks (No GPS)
1. Open **[BRouter-web](https://brouter.de/brouter-web/)** (select the *Trekking* or *Fastbike* profile so it snaps automatically to bike trails & rail-trails) or **[geojson.io](https://geojson.io/)**.
2. Trace the approximate early-weeks route and export as **GeoJSON** (`reconstructed-early.geojson`).
   - **Single line:** Export one continuous `LineString` — `merge-route.ts` will automatically divide it across all `"source": "reconstructed"` days in order.
   - **Per-day precision (recommended):** Export a `FeatureCollection` where each `LineString` feature has `"properties": { "day_id": "day-01" }`.
3. The pipeline automatically tags these segments `"source": "reconstructed"` so both the build-time inline SVG map and the interactive SVG map render them as a **dashed line**.

## 2. Exporting RideWithGPS `.gpx` Tracks
1. Export daily rides from RideWithGPS as `.gpx` files into an external folder (e.g. `~/tour-raw/gpx/`).
2. Name files `day-04.gpx`, `day-05.gpx`, … (or specify `gpx_file` / `track_file` explicitly on each day in your `days.json`). Legacy `.tcx` files are also auto-detected if needed.
3. `ingest-gpx.ts` parses `<trkpt>` (or `<rtept>` fallback) coordinates, elevation, and timestamps, computes exact distance & smoothed elevation gain from the full track, extracts a downsampled elevation profile, and runs **Douglas-Peucker simplification** (`--tolerance`, default `0.0008°` ≈ 80 m) to keep `static/tour/data/route.geojson` to a few hundred KB.

## 3. Running with Your Real Data
1. Copy `fixtures/pipeline.config.json` to an external folder (or `my-tour.config.json`, gitignored) and point `inputs.*` to your local folders:
   ```json
   {
     "meta": {
       "title": "My Cross-Country Tour",
       "media_base_url": "./media"
     },
     "inputs": {
       "reconstructed_geojson": "/Users/davis/tour-raw/early-weeks.geojson",
       "gpx_dir": "/Users/davis/tour-raw/gpx",
       "photos_dir": "/Users/davis/tour-raw/photos",
       "supernote_dir": "/Users/davis/tour-raw/supernote",
       "audio_dir": "/Users/davis/tour-raw/audio",
       "days_manifest": "/Users/davis/tour-raw/days.json"
     },
     "outputs": {
       "route_geojson": "static/tour/data/route.geojson",
       "chronicle_json": "data/tour/chronicle.json",
       "svg_map": "templates/partials/tour-map.svg",
       "media_out_dir": "static/tour/media"
     }
   }
   ```
2. Run:
   ```bash
   node tools/tour-pipeline/run-pipeline.ts --config /Users/davis/tour-raw/pipeline.config.json
   ```
3. Build & preview the site with Zola as usual.

## 4. Flipping Media Hosting to Cloudflare R2 Later
1. Sync the processed `static/tour/media/` folder (or point `outputs.media_out_dir` to a local staging folder outside git) to your Cloudflare R2 bucket:
   ```bash
   rclone sync /path/to/staged-media r2:your-bucket/tour --progress
   ```
2. Change one line in your pipeline config (or `data/tour/chronicle.json`):
   ```json
   "media_base_url": "https://media.thedav.is/tour"
   ```
3. Re-run `zola build`. Every `<picture>`, `<img>`, and `<audio>` element immediately serves from R2 while HTML, CSS, JS, GeoJSON, and the inline SVG map remain self-contained on GitHub Pages.

## Regenerating Sample Fixtures
```bash
node tools/tour-pipeline/generate-fixtures.ts
```
