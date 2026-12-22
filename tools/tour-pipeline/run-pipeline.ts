import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ChronicleDay,
  ChronicleDocument,
  DayBlock,
  HandwritingAsset,
  ImageAsset,
  RouteSource,
} from "./lib/types.ts";
import { mergeRoute } from "./merge-route.ts";
import { processPhoto } from "./process-photos.ts";
import { processSupernotePng } from "./process-supernote.ts";
import { processAudio } from "./process-audio.ts";
import { generateSvgMap } from "./generate-svg-map.ts";

interface RawImageSpec {
  raw_file: string;
  key?: string;
  alt: string;
  caption?: string;
}

interface RawHandwritingSpec {
  raw_file: string;
  key?: string;
  alt: string;
  page_label?: string;
  transcript: string;
}

interface RawAudioSpec {
  raw_file: string;
  key?: string;
  title: string;
  transcript: string;
}

type RawBlock =
  | { type: "phone_note"; heading?: string; timestamp?: string; text: string }
  | { type: "prose"; text: string }
  | { type: "pullquote"; text: string; attribution?: string }
  | { type: "field_note"; label: string; text: string }
  | { type: "photo"; layout?: "wide" | "inline" | "inset"; image: RawImageSpec }
  | { type: "photo_grid"; columns?: 2 | 3; images: RawImageSpec[] }
  | { type: "handwriting"; pages: RawHandwritingSpec[] }
  | { type: "audio"; audio: RawAudioSpec };

interface RawDaySpec {
  id: string;
  day_number: number;
  date: string;
  date_display: string;
  title: string;
  location: string;
  state: string;
  source: RouteSource;
  track_file?: string;
  gpx_file?: string;
  tcx_file?: string;
  camp?: string;
  weather?: string;
  summary: string;
  blocks: RawBlock[];
}

export interface PipelineConfig {
  meta: {
    title: string;
    subtitle: string;
    route_name: string;
    date_range: string;
    media_base_url: string;
    intro: string;
  };
  inputs: {
    reconstructed_geojson?: string;
    gpx_dir?: string;
    tracks_dir?: string;
    tcx_dir?: string;
    photos_dir?: string;
    supernote_dir?: string;
    audio_dir?: string;
    days_manifest: string;
  };
  outputs: {
    route_geojson: string;
    chronicle_json: string;
    svg_map: string;
    media_out_dir: string;
  };
  simplify_tolerance_deg?: number;
  force_media?: boolean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function resolveFrom(baseDir: string, relOrAbs: string): string {
  return path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(baseDir, relOrAbs);
}

export function runPipeline(configPath: string): void {
  const absConfigPath = path.resolve(configPath);
  const configDir = path.dirname(absConfigPath);
  const cfg = JSON.parse(readFileSync(absConfigPath, "utf8")) as PipelineConfig;

  const daysManifestPath = resolveFrom(configDir, cfg.inputs.days_manifest);
  const rawDays = JSON.parse(
    readFileSync(daysManifestPath, "utf8")
  ) as RawDaySpec[];

  const routeOutPath = resolveFrom(REPO_ROOT, cfg.outputs.route_geojson);
  const chronicleOutPath = resolveFrom(REPO_ROOT, cfg.outputs.chronicle_json);
  const svgOutPath = resolveFrom(REPO_ROOT, cfg.outputs.svg_map);
  const mediaOutDir = resolveFrom(REPO_ROOT, cfg.outputs.media_out_dir);

  const photosDir = cfg.inputs.photos_dir
    ? resolveFrom(configDir, cfg.inputs.photos_dir)
    : undefined;
  const supernoteDir = cfg.inputs.supernote_dir
    ? resolveFrom(configDir, cfg.inputs.supernote_dir)
    : undefined;
  const audioDir = cfg.inputs.audio_dir
    ? resolveFrom(configDir, cfg.inputs.audio_dir)
    : undefined;
  const rawTracksDir =
    cfg.inputs.gpx_dir ?? cfg.inputs.tracks_dir ?? cfg.inputs.tcx_dir;
  const tracksDir = rawTracksDir
    ? resolveFrom(configDir, rawTracksDir)
    : undefined;
  const reconstructedPath = cfg.inputs.reconstructed_geojson
    ? resolveFrom(configDir, cfg.inputs.reconstructed_geojson)
    : undefined;

  console.log(`[tour-pipeline] Merging route for ${rawDays.length} days...`);
  const mergedRoute = mergeRoute({
    days: rawDays.map((d) => ({
      id: d.id,
      day_number: d.day_number,
      date: d.date,
      title: d.title,
      location: d.location,
      source: d.source,
      track_file: d.track_file ?? d.gpx_file ?? d.tcx_file,
    })),
    reconstructedGeojsonPath: reconstructedPath,
    tracksDir,
    outPath: routeOutPath,
    toleranceDeg: cfg.simplify_tolerance_deg ?? 0.0008,
  });

  const statsByDay = new Map(
    mergedRoute.features.map((f) => [f.properties.day_id, f.properties.stats])
  );

  const forceMedia = Boolean(cfg.force_media);
  const statesSet = new Set<string>();
  const chronicleDays: ChronicleDay[] = [];

  for (const rawDay of rawDays) {
    statesSet.add(rawDay.state);
    const stats = statsByDay.get(rawDay.id);
    if (!stats) {
      throw new Error(`No computed route stats found for ${rawDay.id}`);
    }

    const blocks: DayBlock[] = [];

    for (const block of rawDay.blocks) {
      if (
        block.type === "phone_note" ||
        block.type === "prose" ||
        block.type === "pullquote" ||
        block.type === "field_note"
      ) {
        blocks.push(block);
      } else if (block.type === "photo") {
        if (!photosDir) throw new Error("photos_dir required for photo block");
        const inPath = path.join(photosDir, block.image.raw_file);
        const key =
          block.image.key ??
          `photos/${rawDay.id}-${path.basename(block.image.raw_file, path.extname(block.image.raw_file))}`;
        const processed = processPhoto(inPath, mediaOutDir, key, forceMedia);
        const image: ImageAsset = {
          ...processed,
          alt: block.image.alt,
          ...(block.image.caption ? { caption: block.image.caption } : {}),
        };
        blocks.push({
          type: "photo",
          ...(block.layout ? { layout: block.layout } : {}),
          image,
        });
      } else if (block.type === "photo_grid") {
        if (!photosDir)
          throw new Error("photos_dir required for photo_grid block");
        const images: ImageAsset[] = block.images.map((spec) => {
          const inPath = path.join(photosDir, spec.raw_file);
          const key =
            spec.key ??
            `photos/${rawDay.id}-${path.basename(spec.raw_file, path.extname(spec.raw_file))}`;
          const processed = processPhoto(inPath, mediaOutDir, key, forceMedia);
          return {
            ...processed,
            alt: spec.alt,
            ...(spec.caption ? { caption: spec.caption } : {}),
          };
        });
        blocks.push({
          type: "photo_grid",
          columns: block.columns ?? (images.length >= 3 ? 3 : 2),
          images,
        });
      } else if (block.type === "handwriting") {
        if (!supernoteDir)
          throw new Error("supernote_dir required for handwriting block");
        const pages: HandwritingAsset[] = block.pages.map((spec) => {
          if (!spec.transcript || !spec.transcript.trim()) {
            throw new Error(
              `Missing accessibility transcript for handwriting page ${spec.raw_file} (${rawDay.id})`
            );
          }
          const inPath = path.join(supernoteDir, spec.raw_file);
          const key =
            spec.key ??
            `notes/${rawDay.id}-${path.basename(spec.raw_file, path.extname(spec.raw_file))}.png`;
          const processed = processSupernotePng(inPath, mediaOutDir, key, {
            force: forceMedia,
          });
          return {
            ...processed,
            alt: spec.alt,
            ...(spec.page_label ? { page_label: spec.page_label } : {}),
            transcript: spec.transcript,
          };
        });
        blocks.push({ type: "handwriting", pages });
      } else if (block.type === "audio") {
        if (!audioDir) throw new Error("audio_dir required for audio block");
        if (!block.audio.transcript || !block.audio.transcript.trim()) {
          throw new Error(
            `Missing accessibility transcript for audio ${block.audio.raw_file} (${rawDay.id})`
          );
        }
        const inPath = path.join(audioDir, block.audio.raw_file);
        const key =
          block.audio.key ??
          `audio/${rawDay.id}-${path.basename(block.audio.raw_file, path.extname(block.audio.raw_file))}.mp3`;
        const processed = processAudio(inPath, mediaOutDir, key, forceMedia);
        blocks.push({
          type: "audio",
          audio: {
            ...processed,
            title: block.audio.title,
            transcript: block.audio.transcript,
          },
        });
      }
    }

    chronicleDays.push({
      id: rawDay.id,
      day_number: rawDay.day_number,
      date: rawDay.date,
      date_display: rawDay.date_display,
      title: rawDay.title,
      location: rawDay.location,
      state: rawDay.state,
      source: rawDay.source,
      ...(rawDay.camp ? { camp: rawDay.camp } : {}),
      ...(rawDay.weather ? { weather: rawDay.weather } : {}),
      summary: rawDay.summary,
      stats,
      blocks,
    });
  }

  const doc: ChronicleDocument = {
    ...cfg.meta,
    totals: {
      days: chronicleDays.length,
      distance_mi: mergedRoute.metadata.total_distance_mi,
      distance_km: mergedRoute.metadata.total_distance_km,
      elevation_gain_ft: mergedRoute.metadata.total_elevation_gain_ft,
      recorded_distance_mi: mergedRoute.metadata.recorded_distance_mi,
      reconstructed_distance_mi: mergedRoute.metadata.reconstructed_distance_mi,
      states_crossed: Array.from(statesSet),
    },
    days: chronicleDays,
  };

  mkdirSync(path.dirname(chronicleOutPath), { recursive: true });
  writeFileSync(chronicleOutPath, JSON.stringify(doc, null, 2) + "\n");

  const usStatesPath = path.join(__dirname, "data/us-states.geojson");
  generateSvgMap({
    usStatesGeojsonPath: usStatesPath,
    route: mergedRoute,
    outSvgPath: svgOutPath,
  });

  console.log(
    `[tour-pipeline] Done!\n` +
      `  Route GeoJSON : ${path.relative(REPO_ROOT, routeOutPath)} (${mergedRoute.metadata.total_distance_mi} mi total)\n` +
      `  Chronicle JSON: ${path.relative(REPO_ROOT, chronicleOutPath)} (${chronicleDays.length} days)\n` +
      `  Inline SVG Map: ${path.relative(REPO_ROOT, svgOutPath)}`
  );
}

// CLI entrypoint
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const idx = process.argv.indexOf("--config");
  const configPath =
    idx >= 0 && process.argv[idx + 1]
      ? process.argv[idx + 1]
      : path.join(__dirname, "fixtures/pipeline.config.json");
  runPipeline(configPath);
}
